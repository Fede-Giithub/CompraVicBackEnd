// Lógica del asistente virtual con IA (Fase 4 / Etapa 4A + Etapa 4B)
//
// Cada conversación se guarda en MongoDB:
// - ChatSession: la conversación (de un usuario logueado o de un invitado por sessionId)
// - ChatMessage: cada turno (user / assistant / tool)
//
// El modelo recibe como contexto los últimos CONTEXT_MESSAGES_LIMIT mensajes de
// la sesión, así puede responder recordando lo que se habló antes.
//
// Etapa 4B (tool calling): el catálogo ya no viaja dentro del system prompt. El
// modelo tiene herramientas (ver aiToolsService) que consultan MongoDB y decide
// cuáles usar en un bucle de hasta MAX_TOOL_ROUNDS rondas; los productos que
// devuelven esas herramientas se resumen en `referencedProducts` para el front.
// Si la API externa (OpenRouter) falla, se responde 503 con un mensaje amigable.

import { generateText, ModelMessage, stepCountIs } from "ai"
import { randomUUID } from "node:crypto"
import { FilterQuery, Types } from "mongoose"
import openrouter from "../config/configai"
import env from "../config/env"
import AppError from "../errors/AppError"
import { ChatRole } from "../interfaces/IchatMessage"
import IchatMessage from "../interfaces/IchatMessage"
import ChatMessage from "../model/ChatMessageModel"
import ChatSession from "../model/ChatSessionModel"
import { AiProductReference, createAssistantTools } from "./aiToolsService"

// Cuántos mensajes previos de la sesión se le pasan al modelo como contexto
export const CONTEXT_MESSAGES_LIMIT = 10

// Rondas de tool calling por turno: cada ronda es una ida y vuelta con el modelo
// en la que puede llamar herramientas. En la ronda siguiente a la última se
// apagan las herramientas, así el modelo queda obligado a responder con texto y
// no hay forma de entrar en un bucle infinito de llamadas.
export const MAX_TOOL_ROUNDS = 3

// Tope de productos distintos que se devuelven en referencedProducts
export const REFERENCED_PRODUCTS_LIMIT = 6

// Tope de tokens de la respuesta: el asistente responde corto y conciso
const MAX_REPLY_TOKENS = 800

// Respuesta amigable cuando la API externa no responde bien
export const AI_UNAVAILABLE_MESSAGE =
  "El asistente virtual no está disponible en este momento. Intentá nuevamente en unos minutos."

// Lo mínimo de la sesión que necesita el controller
export interface ChatSessionHandle {
  _id: Types.ObjectId
  sessionId: string
  title: string | null
}

// Turno de la conversación tal como se le pasa al modelo
export interface ChatContextMessage {
  role: ChatRole
  content: string
}

export interface ChatMessagePayload {
  id: string
  role: ChatRole
  content: string
  createdAt?: Date
  updatedAt?: Date
}

export interface ChatHistoryPayload {
  sessionId: string
  title: string | null
  createdAt?: Date
  updatedAt?: Date
  messages: ChatMessagePayload[]
}

// Lo que devuelve generateAssistantReply: el texto para guardar en el historial
// y los productos que mencionó la respuesta (tarjetas de producto en el front)
export interface AssistantReplyPayload {
  reply: string
  referencedProducts: AiProductReference[]
}

// Título de la sesión: el primer mensaje del usuario, recortado a 80 caracteres
// (el mismo tope que tiene el campo en el modelo)
export const buildSessionTitle = (message: string): string => {
  const clean = message.replace(/\s+/g, " ").trim()

  return clean.length > 80 ? `${clean.slice(0, 77).trimEnd()}...` : clean
}

// Busca la sesión por sessionId. Si no existe (o no se mandó sessionId) la crea:
// así el invitado puede guardar el id en el front y retomar el chat más tarde.
export const getOrCreateChatSession = async (options: {
  sessionId?: string
  userId?: string
  title?: string
}): Promise<ChatSessionHandle> => {
  const { sessionId, userId, title } = options

  if (sessionId) {
    const existing = await ChatSession.findOne({ sessionId }).select("sessionId title").lean()

    if (existing) {
      return { _id: existing._id, sessionId: existing.sessionId, title: existing.title ?? null }
    }
  }

  try {
    const created = await ChatSession.create({
      sessionId: sessionId ?? randomUUID(),
      user: userId ?? null,
      title: title ?? null
    })

    return { _id: created._id, sessionId: created.sessionId, title: created.title ?? null }
  } catch (error) {
    // Dos requests simultáneas con el mismo sessionId nuevo: el índice único
    // deja pasar una sola; la otra reutiliza la sesión que se acaba de crear
    if (sessionId && (error as { code?: number }).code === 11000) {
      const existing = await ChatSession.findOne({ sessionId }).select("sessionId title").lean()

      if (existing) {
        return { _id: existing._id, sessionId: existing.sessionId, title: existing.title ?? null }
      }
    }

    throw error
  }
}

// Marca la sesión como usada recién: updatedAt pasa a ser la fecha del último mensaje
export const touchChatSession = async (sessionId: Types.ObjectId): Promise<void> => {
  await ChatSession.updateOne({ _id: sessionId }, { $set: { updatedAt: new Date() } })
}

// Últimos mensajes previos de la sesión (se excluye el mensaje recién guardado,
// que viaja aparte como último turno del usuario) en orden cronológico
export const getContextMessages = async (
  sessionId: Types.ObjectId,
  excludeMessageId?: Types.ObjectId
): Promise<ChatContextMessage[]> => {
  const filter: FilterQuery<IchatMessage> = { session: sessionId }

  if (excludeMessageId) filter._id = { $ne: excludeMessageId }

  const messages = await ChatMessage.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(CONTEXT_MESSAGES_LIMIT)
    .lean()

  return messages.reverse().map((message) => ({ role: message.role, content: message.content }))
}

// System prompt del asistente. Es fijo (ya no incluye el catálogo): los datos
// reales de productos, pedidos y carrito los traen las herramientas.
// Si el request no viene autenticado, las herramientas de pedidos y carrito no
// existen: el prompt se lo avisa al modelo para que pida iniciar sesión.
const buildSystemPrompt = ({ authenticated }: { authenticated: boolean }): string => {
  const accountTools = authenticated
    ? `- getMyOrders: últimos pedidos del usuario logueado (número, estado, total, productos y fecha del último cambio de estado). Usala cuando pregunte por sus pedidos ("¿dónde está mi pedido?", "¿llegó mi compra?").
- getMyCart: carrito actual del usuario logueado (productos, cantidades, subtotal y advertencias). Usala cuando pregunte por su carrito.`
    : `En esta conversación no hay un usuario autenticado, así que no tenés herramientas para consultar pedidos ni el carrito. Si el usuario pregunta por sus pedidos o por su carrito, pedile que inicie sesión para poder ayudarlo.`

  return `Sos el asistente virtual de CompraVic, una tienda online.
Respondé siempre en español y de forma amable y concisa.
Ayudá solo con temas de la tienda: productos, precios, stock, pedidos, carrito y cupones. Si te preguntan algo que no tiene que ver con la tienda, redirigí la conversación.
Tené en cuenta los mensajes anteriores de la conversación para mantener el contexto.

Herramientas:
- searchProducts: busca hasta 6 productos activos del catálogo. Usala siempre que el usuario pida productos, pregunte por precios o stock o pida recomendaciones. Podés acotar por categoría, precio máximo y disponibilidad.
- getProductDetail: trae la descripción completa, el stock y el precio de un producto puntual (por id o slug). Usala cuando pregunte por un producto específico o necesites más detalle.
${accountTools}

Reglas:
- Nunca inventes productos, precios, stock, pedidos ni números de pedido: respondé solo con lo que devuelvan las herramientas.
- El precio final de un producto es discountPrice cuando no es null y es menor que price; si no, es price. Un producto con stock 0 no está disponible.
- Si searchProducts no encuentra nada, decilo con sinceridad y proponé alternativas (otra categoría, otro precio máximo).
- Ofrecé solo productos que devolvieron las herramientas y sé breve.`
}

// Le pide la respuesta al modelo con el contexto de la sesión. El modelo puede
// llamar herramientas hasta MAX_TOOL_ROUNDS rondas; los productos que devuelvan
// searchProducts y getProductDetail se devuelven en `referencedProducts` para
// que el front arme las tarjetas de producto. Cualquier falla de la API externa
// se traduce en un 503 con un mensaje amigable.
export const generateAssistantReply = async (options: {
  message: string
  history: ChatContextMessage[]
  userId?: string | null
}): Promise<AssistantReplyPayload> => {
  const { message, history, userId } = options

  // Solo los turnos de texto viajan al modelo: los "tool" son de una etapa futura
  const context: ModelMessage[] = history
    .filter((turn) => turn.role === "user" || turn.role === "assistant")
    .map((turn) => ({ role: turn.role as "user" | "assistant", content: turn.content }))

  // Productos que devolvieron las herramientas en este turno: sin repetir y en
  // orden de aparición (Map conserva el orden de inserción)
  const referenced = new Map<string, AiProductReference>()

  const tools = createAssistantTools({
    userId,
    onProductsReferenced: (products) => {
      for (const product of products) {
        if (referenced.size >= REFERENCED_PRODUCTS_LIMIT) break
        if (!referenced.has(product.id)) referenced.set(product.id, product)
      }
    }
  })

  try {
    const { text } = await generateText({
      model: openrouter(env.OPENROUTER_MODEL),
      system: buildSystemPrompt({ authenticated: Boolean(userId) }),
      // Historial de la sesión (del más viejo al más nuevo) + el mensaje actual
      messages: [...context, { role: "user", content: message }],
      tools,
      // Bucle controlado: hasta MAX_TOOL_ROUNDS rondas de herramientas + la
      // respuesta final. En la última ronda se apagan las herramientas y se
      // fuerza texto, así el modelo no puede seguir pidiendo herramientas.
      stopWhen: stepCountIs(MAX_TOOL_ROUNDS + 1),
      prepareStep: ({ stepNumber }) =>
        stepNumber >= MAX_TOOL_ROUNDS ? { activeTools: [], toolChoice: "none" } : undefined,
      maxOutputTokens: MAX_REPLY_TOKENS
    })

    const reply = text.trim()

    if (!reply) {
      throw new Error("El modelo devolvió una respuesta vacía")
    }

    return { reply, referencedProducts: [...referenced.values()] }
  } catch (error) {
    console.error("❌ Error al consultar la IA:", error instanceof Error ? error.message : error)

    throw AppError.unavailable(AI_UNAVAILABLE_MESSAGE)
  }
}

// Historial completo de una sesión (del mensaje más viejo al más nuevo)
export const getChatHistory = async (sessionId: string): Promise<ChatHistoryPayload> => {
  const session = await ChatSession.findOne({ sessionId }).lean()

  if (!session) {
    throw AppError.notFound("Sesión de chat no encontrada")
  }

  const messages = await ChatMessage.find({ session: session._id })
    .sort({ createdAt: 1, _id: 1 })
    .lean()

  return {
    sessionId: session.sessionId,
    title: session.title ?? null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messages: messages.map((message) => ({
      id: String(message._id),
      role: message.role,
      content: message.content,
      createdAt: message.createdAt,
      updatedAt: message.updatedAt
    }))
  }
}

// Borra la sesión y todos sus mensajes (en el front equivale a "reiniciar chat")
export const deleteChatSession = async (sessionId: string): Promise<{ deletedMessages: number }> => {
  const session = await ChatSession.findOneAndDelete({ sessionId }).select("_id").lean()

  if (!session) {
    throw AppError.notFound("Sesión de chat no encontrada")
  }

  const { deletedCount } = await ChatMessage.deleteMany({ session: session._id })

  return { deletedMessages: deletedCount ?? 0 }
}
