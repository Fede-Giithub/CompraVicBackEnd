// Verificación end-to-end de la Fase 4 / Etapa 4A y 4B: asistente virtual con
// historial persistente, guardrails y tool calling (POST /ai/chat, GET y DELETE
// /ai/chat/:sessionId).
//
// Levanta la app en un puerto libre y prueba por HTTP:
// - POST /ai/chat sin sessionId: abre una ChatSession nueva (título = primer
//   mensaje) y devuelve el sessionId para seguir la conversación;
// - memoria: el segundo mensaje de la misma sesión viaja al modelo con el turno
//   anterior como contexto, así el asistente recuerda lo que se habló antes;
// - tool calling (Etapa 4B): los productos que devuelven las herramientas viajan
//   en `referencedProducts` de la respuesta (y el turno de invitado llega al
//   modelo sin userId, así no se habilitan las herramientas de pedidos/carrito);
// - si el modelo falla: 503 con un mensaje amigable y el turno del usuario no
//   queda guardado (el historial no se ensucia y el reintento no duplica);
// - validaciones: mensaje vacío y mensaje de más de 1000 caracteres -> 400;
// - GET /ai/chat/:sessionId: historial completo en orden cronológico;
// - DELETE /ai/chat/:sessionId: borra la sesión y todos sus mensajes;
// - sesión inexistente: 404 en GET y DELETE; sessionId con formato inválido: 400;
// - rate limit: 429 al pasarse del límite por IP (AI_RATE_LIMIT_MAX);
// - getContextMessages: el contexto del modelo se corta en los últimos 10
//   mensajes (CONTEXT_MESSAGES_LIMIT).
//
// Las herramientas en sí (búsqueda de productos, detalle, pedidos y carrito)
// se verifican contra MongoDB en verifyAiTools.ts.
//
// Igual que verifyPayments con Mercado Pago, acá NO se llama a la API real de
// OpenRouter: se inyecta una "IA falsa" que arma la respuesta con el contexto
// que recibe. Así la prueba es repetible, no gasta tokens y no depende de que
// el modelo :free siga disponible (por eso no hace falta OPENROUTER_API_KEY).
//
// OJO: el script hace 6 POST a /ai/chat. El límite por IP es de 5 cada 5 minutos
// (AI_RATE_LIMIT_MAX / AI_RATE_LIMIT_WINDOW_MINUTES) y la 6.ª petición es la
// que verifica el 429: si se corre el script dos veces seguidas se puede ver un
// 429 en la primera petición hasta que se reinicie la ventana.
//
// Uso:
//   npm run verify:ai

import { AddressInfo } from "node:net"
import mongoose, { Types } from "mongoose"
// OJO: config/env es el primer import para que el .env esté cargado
import env from "../config/env"
import app from "../app"
import AppError from "../errors/AppError"
import ChatMessage from "../model/ChatMessageModel"
import ChatSession from "../model/ChatSessionModel"
import {
  AI_UNAVAILABLE_MESSAGE,
  CONTEXT_MESSAGES_LIMIT,
  getContextMessages
} from "../services/chatService"
import type { AiProductReference } from "../services/aiToolsService"
import type { AssistantReplyPayload, ChatContextMessage } from "../services/chatService"
import { MAX_CHAT_MESSAGE_LENGTH } from "../validators/aiValidator"

// ---- "IA falsa" ----
// El controller llama a chatService.generateAssistantReply (la función que habla
// con OpenRouter): se reemplaza por esta versión, que solo puede "recordar" lo
// que le llega en el contexto de la sesión, igual que el modelo real.
interface ModelCall {
  message: string
  history: ChatContextMessage[]
  userId?: string | null
}

let lastModelCall: ModelCall | null = null

// Palabra que hace fallar al modelo falso (simula la API externa caída)
const MODEL_DOWN_KEYWORD = "SINMODELO"

// Palabra que hace que el modelo falso "llame" a searchProducts: simula un turno
// con tool calling devolviendo el producto que quedaría en referencedProducts
const PRODUCT_KEYWORD = "busco una notebook"

const NAME_REGEX = /me llamo ([A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+)/i

// Producto de mentira con la misma forma que devuelven las herramientas
const FAKE_PRODUCT: AiProductReference = {
  id: new Types.ObjectId().toString(),
  name: "Notebook Gamer Pro",
  slug: "notebook-gamer-pro",
  price: 1200,
  discountPrice: 999,
  stock: 4,
  category: { id: new Types.ObjectId().toString(), name: "Notebooks", slug: "notebooks" }
}

const fakeGenerateAssistantReply = async ({
  message,
  history,
  userId
}: ModelCall): Promise<AssistantReplyPayload> => {
  lastModelCall = { message, history, userId }

  if (message.includes(MODEL_DOWN_KEYWORD)) {
    // Lo mismo que hace generateAssistantReply cuando falla OpenRouter
    throw AppError.unavailable(AI_UNAVAILABLE_MESSAGE)
  }

  // "¿Cómo me llamo?": el nombre no está en el mensaje actual, solo en el
  // contexto que arrastra la sesión. Si el contexto no llegó, no lo sabe.
  if (/c[oó]mo me llamo/i.test(message)) {
    const names = [...history, { role: "user", content: message }]
      .map((turn) => NAME_REGEX.exec(turn.content)?.[1])
      .filter((name): name is string => Boolean(name))

    return {
      reply: names.length > 0 ? `Te llamás ${names[names.length - 1]}.` : "No sé tu nombre.",
      referencedProducts: []
    }
  }

  return {
    reply: `Respuesta a: ${message}`,
    // Solo el turno de búsqueda de productos "usa una herramienta"
    referencedProducts: message.includes(PRODUCT_KEYWORD) ? [FAKE_PRODUCT] : []
  }
}

// Se parchea el export del servicio: el controller lo invoca como
// chatService.generateAssistantReply(...), así que toma esta versión
const chatService = require("../services/chatService") as {
  generateAssistantReply: (options: ModelCall) => Promise<AssistantReplyPayload>
}

chatService.generateAssistantReply = fakeGenerateAssistantReply

// El asistente queda "configurado" para que el controller no corte con 503
// antes de llegar al modelo falso (no se usa la API real)
env.aiConfigured = true

interface ApiResult {
  status: number
  // El body varía según el endpoint: se inspecciona en cada verificación
  body: any
}

const assert = (condition: unknown, message: string): void => {
  if (!condition) {
    throw new Error(`❌ ${message}`)
  }

  console.log(`✅ ${message}`)
}

const main = async (): Promise<void> => {
  await mongoose.connect(env.URI_DB)

  const server = app.listen(0)
  await new Promise<void>((resolve) => server.once("listening", () => resolve()))

  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  // Todo lo que crea el script se anota acá para borrarlo al final
  const createdSessionIds: string[] = []
  let cappedSessionId: Types.ObjectId | undefined

  const api = async (
    method: string,
    path: string,
    options: { token?: string; body?: unknown } = {}
  ): Promise<ApiResult> => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    })

    const text = await response.text()

    return { status: response.status, body: text ? JSON.parse(text) : null }
  }

  try {
    // ---- 1) sesión nueva: sin sessionId el backend abre la conversación ----
    const firstName = "Valentina"
    const firstMessage = `Hola, me llamo ${firstName} y busco una notebook`

    let res = await api("POST", "/ai/chat", { body: { message: firstMessage } })

    // Es el primer POST del script: si el límite por IP ya está agotado, no
    // tiene sentido seguir (el mensaje de error explica qué hacer)
    if (res.status === 429) {
      throw new Error(
        `Se alcanzó el límite por IP de POST /ai/chat (AI_RATE_LIMIT_MAX=${env.AI_RATE_LIMIT_MAX} cada ${env.AI_RATE_LIMIT_WINDOW_MINUTES} minutos). Esperá unos minutos y volvé a correr el script.`
      )
    }

    assert(
      res.status === 200 &&
        res.body.success === true &&
        res.body.reply === `Respuesta a: ${firstMessage}` &&
        typeof res.body.messageId === "string",
      `POST /ai/chat sin sessionId responde con la reply y el id del mensaje guardado (dio ${res.status})`
    )

    const firstReplyId: string = res.body.messageId
    const sessionId: string = res.body.sessionId

    // Tool calling (Etapa 4B): los productos que devolvieron las herramientas
    // viajan en referencedProducts de la respuesta
    assert(
      Array.isArray(res.body.referencedProducts) &&
        res.body.referencedProducts.length === 1 &&
        res.body.referencedProducts[0].id === FAKE_PRODUCT.id &&
        res.body.referencedProducts[0].slug === FAKE_PRODUCT.slug &&
        res.body.referencedProducts[0].price === FAKE_PRODUCT.price &&
        res.body.referencedProducts[0].discountPrice === FAKE_PRODUCT.discountPrice &&
        res.body.referencedProducts[0].stock === FAKE_PRODUCT.stock &&
        res.body.referencedProducts[0].category?.slug === FAKE_PRODUCT.category?.slug,
      "POST /ai/chat devuelve en referencedProducts los productos que devolvieron las herramientas"
    )

    assert(
      typeof sessionId === "string" && /^[A-Za-z0-9._:-]{8,80}$/.test(sessionId),
      "POST /ai/chat devuelve el sessionId de la sesión nueva para seguir el chat"
    )

    createdSessionIds.push(sessionId)

    const session = await ChatSession.findOne({ sessionId }).lean()

    if (!session) {
      throw new Error(`❌ No se creó la ChatSession ${sessionId}`)
    }

    assert(
      session.user === null && session.title === firstMessage,
      "La ChatSession se guarda con el título sacado del primer mensaje y sin usuario (invitado)"
    )

    assert(
      (lastModelCall?.history.length ?? -1) === 0,
      "En el primer mensaje de la sesión el modelo no recibe contexto previo"
    )

    assert(
      lastModelCall?.userId === null,
      "Un chat de invitado llega al modelo sin userId: no se habilitan las herramientas de pedidos ni de carrito"
    )

    // ---- 2) memoria: el segundo mensaje de la misma sesión lleva el turno anterior ----
    res = await api("POST", "/ai/chat", { body: { message: "¿Cómo me llamo?", sessionId } })

    assert(
      res.status === 200 &&
        res.body.sessionId === sessionId &&
        res.body.reply === `Te llamás ${firstName}.`,
      `El bot recuerda el mensaje anterior de la misma sesión: a "¿Cómo me llamo?" responde "Te llamás ${firstName}." (dio ${res.status})`
    )

    assert(
      Array.isArray(res.body.referencedProducts) && res.body.referencedProducts.length === 0,
      "Si el turno no usó herramientas de productos, referencedProducts vuelve vacío"
    )

    const context = lastModelCall?.history ?? []

    assert(
      context.length === 2 &&
        context[0].role === "user" &&
        context[0].content === firstMessage &&
        context[1].role === "assistant" &&
        context[1].content === `Respuesta a: ${firstMessage}`,
      "El modelo recibe como contexto el turno anterior completo: el mensaje del usuario y la respuesta del asistente"
    )

    // ---- 3) el modelo no responde: 503 amigable y sin basura en el historial ----
    res = await api("POST", "/ai/chat", {
      body: { message: `${MODEL_DOWN_KEYWORD}: ¿tenés stock de la notebook?`, sessionId }
    })

    assert(
      res.status === 503 && res.body.success === false && res.body.error === AI_UNAVAILABLE_MESSAGE,
      `Si el modelo falla, POST /ai/chat responde 503 con un mensaje amigable (dio ${res.status})`
    )

    const messagesAfterFailure = await ChatMessage.countDocuments({ session: session._id })

    assert(
      messagesAfterFailure === 4,
      `El turno que falló no queda guardado: el historial sigue con 4 mensajes (quedaron ${messagesAfterFailure})`
    )

    // ---- 4) validaciones del body (Zod): mensaje de 1 a 1000 caracteres ----
    res = await api("POST", "/ai/chat", { body: { message: "   " } })

    assert(
      res.status === 400 &&
        Array.isArray(res.body.error?.message) &&
        String(res.body.error.message[0]).includes("vacío"),
      `POST /ai/chat con un mensaje vacío responde 400 con el detalle del campo (dio ${res.status})`
    )

    res = await api("POST", "/ai/chat", {
      body: { message: "a".repeat(MAX_CHAT_MESSAGE_LENGTH + 1) }
    })

    assert(
      res.status === 400 &&
        Array.isArray(res.body.error?.message) &&
        String(res.body.error.message[0]).includes(`${MAX_CHAT_MESSAGE_LENGTH}`),
      `POST /ai/chat con más de ${MAX_CHAT_MESSAGE_LENGTH} caracteres responde 400 (dio ${res.status})`
    )

    // ---- 5) historial de la sesión (GET /ai/chat/:sessionId) ----
    res = await api("GET", `/ai/chat/${sessionId}`)

    const history = res.body?.data

    assert(
      res.status === 200 &&
        history.sessionId === sessionId &&
        history.title === firstMessage &&
        history.messages.length === 4 &&
        history.messages.map((message: any) => message.role).join(",") ===
          "user,assistant,user,assistant" &&
        history.messages[0].content === firstMessage &&
        history.messages[1].id === firstReplyId &&
        history.messages[1].content === `Respuesta a: ${firstMessage}` &&
        history.messages[2].content === "¿Cómo me llamo?" &&
        history.messages[3].content === `Te llamás ${firstName}.` &&
        typeof history.messages[0].id === "string",
      `GET /ai/chat/:sessionId devuelve los 4 mensajes en orden cronológico (dio ${res.status})`
    )

    assert(
      !history.messages.some((message: any) => message.content.includes(MODEL_DOWN_KEYWORD)),
      "El mensaje del turno que falló no aparece en el historial"
    )

    res = await api("GET", `/ai/chat/${new Types.ObjectId().toString()}`)

    assert(
      res.status === 404,
      `GET /ai/chat/:sessionId de una sesión inexistente responde 404 (dio ${res.status})`
    )

    res = await api("GET", "/ai/chat/corto")

    assert(
      res.status === 400 && JSON.stringify(res.body.error).includes("sessionId"),
      `GET /ai/chat/:sessionId con un id inválido responde 400 (dio ${res.status})`
    )

    // ---- 6) borrar la sesión (DELETE /ai/chat/:sessionId) ----
    res = await api("DELETE", `/ai/chat/${sessionId}`)

    assert(
      res.status === 200 &&
        res.body.data.sessionId === sessionId &&
        res.body.data.deletedMessages === 4,
      `DELETE /ai/chat/:sessionId borra la sesión y sus 4 mensajes (dio ${res.status})`
    )

    res = await api("GET", `/ai/chat/${sessionId}`)

    assert(
      res.status === 404,
      `La sesión borrada ya no existe: GET responde 404 (dio ${res.status})`
    )

    res = await api("DELETE", `/ai/chat/${sessionId}`)

    assert(
      res.status === 404,
      `DELETE de una sesión inexistente responde 404 (dio ${res.status})`
    )

    assert(
      (await ChatSession.countDocuments({ sessionId })) === 0 &&
        (await ChatMessage.countDocuments({ session: session._id })) === 0,
      "El borrado se lleva la sesión y también sus mensajes (no quedan documentos huérfanos)"
    )

    // ---- 7) contexto: al modelo solo van los últimos 10 mensajes ----
    const capped = await ChatSession.create({
      sessionId: `verify-ai-${Date.now()}-capped`,
      user: null,
      title: "Contexto"
    })

    cappedSessionId = capped._id

    const bulkMessages: Array<{
      session: Types.ObjectId
      role: "user" | "assistant"
      content: string
    }> = Array.from({ length: CONTEXT_MESSAGES_LIMIT + 2 }, (_, index) => ({
      session: capped._id,
      role: index % 2 === 0 ? "user" : "assistant",
      content: `mensaje ${index + 1}`
    }))

    await ChatMessage.insertMany(bulkMessages)

    const contextMessages = await getContextMessages(capped._id)
    const expectedContext = bulkMessages
      .slice(-CONTEXT_MESSAGES_LIMIT)
      .map((message) => message.content)

    assert(
      contextMessages.length === CONTEXT_MESSAGES_LIMIT &&
        contextMessages.map((message) => message.content).join("|") ===
          expectedContext.join("|"),
      `getContextMessages devuelve solo los últimos ${CONTEXT_MESSAGES_LIMIT} mensajes, del más viejo al más nuevo`
    )

    // ---- 8) rate limit por IP: la 6.ª petición del script ----
    res = await api("POST", "/ai/chat", { body: { message: "   " } })

    if (env.AI_RATE_LIMIT_MAX <= 5) {
      assert(
        res.status === 429,
        `Al pasarse del límite por IP, POST /ai/chat responde 429 (dio ${res.status})`
      )
    } else {
      console.log(
        `ℹ️  Se omite la prueba del 429 por IP: AI_RATE_LIMIT_MAX=${env.AI_RATE_LIMIT_MAX} y el script solo hace 6 POST a /ai/chat`
      )
    }

    console.log("\n🎉 Todo OK: asistente virtual con historial persistente, memoria y guardrails")
  } finally {
    // Solo se borra lo que creó este script: nada de vaciar colecciones enteras
    const sessions = await ChatSession.find({ sessionId: { $in: createdSessionIds } })
      .select("_id")
      .lean()

    await ChatMessage.deleteMany({ session: { $in: sessions.map((item) => item._id) } })
    await ChatSession.deleteMany({ sessionId: { $in: createdSessionIds } })

    if (cappedSessionId) {
      await ChatMessage.deleteMany({ session: cappedSessionId })
      await ChatSession.deleteMany({ _id: cappedSessionId })
    }

    server.close()
    await mongoose.disconnect()
  }
}

main().catch((error) => {
  console.error("\n💥 Falló la verificación:", error instanceof Error ? error.message : error)
  process.exit(1)
})
