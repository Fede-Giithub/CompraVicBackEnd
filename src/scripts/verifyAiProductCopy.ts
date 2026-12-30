// Verificación end-to-end de la Fase 4 / Etapa 4C: copiloto de IA del panel
// (POST /admin/ai/generate-product-copy).
//
// Levanta la app en un puerto libre y prueba por HTTP:
// - permisos: sin token 401, usuario común 403, admin 200;
// - respuesta: { success: true, data: { description, tags, suggestedDiscountText } };
// - keywords: se acepta "gamer, rgb, 16gb" o una lista, y se normaliza (sin
//   vacíos, sin repetir sin distinguir mayúsculas, con tope de 20);
// - validaciones (Zod): nombre/categoría obligatorios y con tope de largo,
//   keywords con tope de 40 caracteres cada una -> 400 con el detalle por campo;
// - si el modelo falla -> 503 con un mensaje amigable (no se filtra el error);
// - sin OPENROUTER_API_KEY (aiConfigured = false) -> 503;
// - normalizeProductCopy: deja la respuesta del modelo dentro del contrato
//   (tags en minúsculas, sin repetir y hasta 8; texto de descuento por defecto
//   si el modelo no propone ninguno; sin descripción se trata como falla 503).
//
// Igual que verifyAiChat, acá NO se llama a la API real de OpenRouter: se
// reemplaza generateProductCopy por una "IA falsa" que devuelve lo que
// devolvería el modelo. Así la prueba es repetible y no gasta tokens.
//
// Uso:
//   npm run verify:ai-copy

import { AddressInfo } from "node:net"
import bcrypt from "bcryptjs"
import mongoose from "mongoose"
// OJO: config/env es el primer import para que el .env esté cargado
import env from "../config/env"
import app from "../app"
import AppError from "../errors/AppError"
import User from "../model/UserModel"
import {
  DEFAULT_SUGGESTED_DISCOUNT_TEXT,
  PRODUCT_COPY_UNAVAILABLE_MESSAGE,
  MAX_COPY_TAGS,
  MAX_COPY_TAG_LENGTH,
  normalizeProductCopy
} from "../services/adminAiService"
import type { ProductCopyResult } from "../services/adminAiService"
import {
  MAX_PRODUCT_COPY_KEYWORD_LENGTH,
  MAX_PRODUCT_COPY_KEYWORDS,
  MAX_PRODUCT_COPY_NAME_LENGTH
} from "../validators/adminAiValidator"
import type { ProductCopyRequestInput } from "../validators/adminAiValidator"

const SUFFIX = Date.now()
const PASSWORD = "verify1234"

// Palabra que hace fallar al modelo falso (simula la API externa caída)
const MODEL_DOWN_KEYWORD = "SINMODELO"

interface StubCall {
  input: ProductCopyRequestInput
}

let lastCall: StubCall | null = null

// "IA falsa": devuelve lo mismo que devolvería el modelo, pasado por
// normalizeProductCopy (que es la que deja la respuesta dentro del contrato)
const fakeGenerateProductCopy = async (
  input: ProductCopyRequestInput
): Promise<ProductCopyResult> => {
  lastCall = { input }

  if (input.name.includes(MODEL_DOWN_KEYWORD)) {
    throw AppError.unavailable(PRODUCT_COPY_UNAVAILABLE_MESSAGE)
  }

  return normalizeProductCopy({
    description: `  ${input.name}   ideal para ${input.category}.  `,
    tags: ["Oferta", "oferta", "Nuevo"],
    suggestedDiscountText: "10% OFF"
  })
}

// Se parchea el export del servicio, igual que verifyAiChat con chatService
const adminAiService = require("../services/adminAiService") as {
  generateProductCopy: (input: ProductCopyRequestInput) => Promise<ProductCopyResult>
}

adminAiService.generateProductCopy = fakeGenerateProductCopy

// El copiloto queda "configurado" para que el controller no corte con 503
// antes de llegar al modelo falso (no se usa la API real)
env.aiConfigured = true

interface ApiResult {
  status: number
  // El body varía según el caso: se inspecciona en cada verificación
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

  const adminEmail = `verify-ai-copy-admin-${SUFFIX}@test.com`
  const regularEmail = `verify-ai-copy-user-${SUFFIX}@test.com`
  const endpoint = "/admin/ai/generate-product-copy"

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
    // ---- usuarios de prueba ----
    // El admin se crea directo en la base: /auth/register siempre crea usuarios comunes
    await User.create({
      email: adminEmail,
      password: await bcrypt.hash(PASSWORD, 10),
      name: "Admin Verify",
      role: "admin"
    })

    await User.create({
      email: regularEmail,
      password: await bcrypt.hash(PASSWORD, 10),
      name: "User Verify",
      role: "user"
    })

    let res = await api("POST", endpoint, {
      body: { name: "Notebook Gamer Pro X", category: "Notebooks" }
    })

    assert(
      res.status === 401 && res.body.success === false,
      `POST ${endpoint} sin token responde 401 (dio ${res.status})`
    )

    res = await api("POST", "/auth/login", { body: { email: adminEmail, password: PASSWORD } })

    assert(res.status === 200 && Boolean(res.body.token), "POST /auth/login del admin")
    const adminToken: string = res.body.token

    res = await api("POST", "/auth/login", { body: { email: regularEmail, password: PASSWORD } })

    assert(res.status === 200 && Boolean(res.body.token), "POST /auth/login del usuario común")
    const userToken: string = res.body.token

    res = await api("POST", endpoint, {
      token: userToken,
      body: { name: "Notebook Gamer Pro X", category: "Notebooks" }
    })

    assert(
      res.status === 403,
      `POST ${endpoint} con un usuario común responde 403 (dio ${res.status})`
    )

    // ---- ficha generada: contrato de salida ----
    // keywords como texto separado por comas
    res = await api("POST", endpoint, {
      token: adminToken,
      body: { name: "Notebook Gamer Pro X", category: "Notebooks", keywords: "gamer, rgb, 16gb" }
    })

    if (res.status === 429) {
      throw new Error(
        `Se alcanzó el límite del copiloto (ADMIN_AI_RATE_LIMIT_MAX=${env.ADMIN_AI_RATE_LIMIT_MAX} cada ${env.ADMIN_AI_RATE_LIMIT_WINDOW_MINUTES} minutos). Esperá unos minutos y volvé a correr el script.`
      )
    }

    assert(
      res.status === 200 &&
        res.body.success === true &&
        res.body.data.description === "Notebook Gamer Pro X ideal para Notebooks." &&
        JSON.stringify(res.body.data.tags) === JSON.stringify(["oferta", "nuevo"]) &&
        res.body.data.suggestedDiscountText === "10% OFF",
      `POST ${endpoint} devuelve { description, tags, suggestedDiscountText } normalizados (dio ${res.status})`
    )

    assert(
      JSON.stringify(lastCall?.input.keywords) === JSON.stringify(["gamer", "rgb", "16gb"]) &&
        lastCall?.input.name === "Notebook Gamer Pro X" &&
        lastCall?.input.category === "Notebooks",
      "Las keywords en texto separado por comas llegan al modelo como una lista"
    )

    // keywords como lista: se sacan vacíos y repetidos (sin distinguir mayúsculas)
    // y se conserva la primera forma en que apareció cada una
    res = await api("POST", endpoint, {
      token: adminToken,
      body: {
        name: "Auriculares Bluetooth",
        category: "Audio",
        keywords: ["Gamer", " gamer ", "   ", "RGB"]
      }
    })

    assert(
      res.status === 200 &&
        JSON.stringify(lastCall?.input.keywords) === JSON.stringify(["Gamer", "RGB"]),
      `Las keywords repetidas (o vacías) se descartan antes de llamar al modelo (dio ${res.status})`
    )

    // Sin keywords: la lista llega vacía al modelo
    res = await api("POST", endpoint, {
      token: adminToken,
      body: { name: "Mouse Inalámbrico", category: "Periféricos" }
    })

    assert(
      res.status === 200 &&
        Array.isArray(lastCall?.input.keywords) &&
        lastCall?.input.keywords.length === 0,
      `Las keywords son opcionales: sin ellas el modelo recibe una lista vacía (dio ${res.status})`
    )

    // ---- el modelo falla: 503 con mensaje amigable ----
    res = await api("POST", endpoint, {
      token: adminToken,
      body: { name: `${MODEL_DOWN_KEYWORD} Teclado`, category: "Periféricos" }
    })

    assert(
      res.status === 503 &&
        res.body.success === false &&
        res.body.error === PRODUCT_COPY_UNAVAILABLE_MESSAGE,
      `Si el modelo falla, POST ${endpoint} responde 503 con un mensaje amigable (dio ${res.status})`
    )

    // ---- sin OPENROUTER_API_KEY: 503 antes de validar ----
    env.aiConfigured = false

    res = await api("POST", endpoint, {
      token: adminToken,
      body: { name: "Notebook Gamer Pro X", category: "Notebooks" }
    })

    env.aiConfigured = true

    assert(
      res.status === 503 && String(res.body.error).includes("no está configurado"),
      `Sin OPENROUTER_API_KEY el copiloto responde 503 (dio ${res.status})`
    )

    // ---- validaciones del body (Zod) ----
    res = await api("POST", endpoint, { token: adminToken, body: { category: "Notebooks" } })

    assert(
      res.status === 400 &&
        Array.isArray(res.body.error?.name) &&
        String(res.body.error.name[0]).includes("obligatorio"),
      `POST ${endpoint} sin nombre responde 400 con el detalle del campo (dio ${res.status})`
    )

    res = await api("POST", endpoint, {
      token: adminToken,
      body: { name: "a", category: "Notebooks" }
    })

    assert(
      res.status === 400 && Array.isArray(res.body.error?.name),
      `POST ${endpoint} con un nombre de 1 carácter responde 400 (dio ${res.status})`
    )

    res = await api("POST", endpoint, {
      token: adminToken,
      body: { name: "x".repeat(MAX_PRODUCT_COPY_NAME_LENGTH + 1), category: "Notebooks" }
    })

    assert(
      res.status === 400 &&
        Array.isArray(res.body.error?.name) &&
        String(res.body.error.name[0]).includes(`${MAX_PRODUCT_COPY_NAME_LENGTH}`),
      `POST ${endpoint} con un nombre de más de ${MAX_PRODUCT_COPY_NAME_LENGTH} caracteres responde 400 (dio ${res.status})`
    )

    res = await api("POST", endpoint, { token: adminToken, body: { name: "Notebook Gamer" } })

    assert(
      res.status === 400 && Array.isArray(res.body.error?.category),
      `POST ${endpoint} sin categoría responde 400 (dio ${res.status})`
    )

    res = await api("POST", endpoint, {
      token: adminToken,
      body: {
        name: "Notebook Gamer",
        category: "Notebooks",
        keywords: `ok, ${"x".repeat(MAX_PRODUCT_COPY_KEYWORD_LENGTH + 1)}`
      }
    })

    assert(
      res.status === 400 &&
        Array.isArray(res.body.error?.keywords) &&
        String(res.body.error.keywords[0]).includes(`${MAX_PRODUCT_COPY_KEYWORD_LENGTH}`),
      `Una keyword de más de ${MAX_PRODUCT_COPY_KEYWORD_LENGTH} caracteres responde 400 (dio ${res.status})`
    )

    res = await api("POST", endpoint, {
      token: adminToken,
      body: { name: "Notebook Gamer", category: "Notebooks", keywords: 123 }
    })

    assert(
      res.status === 400 &&
        Array.isArray(res.body.error?.keywords) &&
        String(res.body.error.keywords[0]).includes("separado por comas"),
      `Unas keywords que no son texto ni lista responden 400 con el formato esperado (dio ${res.status})`
    )

    res = await api("POST", endpoint, {
      token: adminToken,
      body: {
        name: "Notebook Gamer",
        category: "Notebooks",
        keywords: Array.from({ length: MAX_PRODUCT_COPY_KEYWORDS + 1 }, (_, index) => `tag-${index}`)
      }
    })

    assert(
      res.status === 400 &&
        Array.isArray(res.body.error?.keywords) &&
        String(res.body.error.keywords[0]).includes(`${MAX_PRODUCT_COPY_KEYWORDS}`),
      `Más de ${MAX_PRODUCT_COPY_KEYWORDS} keywords responden 400 (dio ${res.status})`
    )

    // ---- normalizeProductCopy: deja la respuesta del modelo en el contrato ----
    const normalized = normalizeProductCopy({
      description: '  "Notebook ideal para jugar."  ',
      tags: ["  Gamer ", "gamer", "", "Rgb", "x".repeat(MAX_COPY_TAG_LENGTH + 10)],
      suggestedDiscountText: "   "
    })

    assert(
      normalized.description === "Notebook ideal para jugar." &&
        JSON.stringify(normalized.tags) ===
          JSON.stringify(["gamer", "rgb", "x".repeat(MAX_COPY_TAG_LENGTH)]) &&
        normalized.suggestedDiscountText === DEFAULT_SUGGESTED_DISCOUNT_TEXT,
      "normalizeProductCopy limpia la descripción, normaliza los tags y pone un texto de descuento por defecto"
    )

    const capped = normalizeProductCopy({
      description: "Producto de prueba",
      tags: Array.from({ length: MAX_COPY_TAGS + 4 }, (_, index) => `tag-${index}`),
      suggestedDiscountText: "15% OFF"
    })

    assert(
      capped.tags.length === MAX_COPY_TAGS && capped.suggestedDiscountText === "15% OFF",
      `Los tags que devuelve el modelo se cortan en ${MAX_COPY_TAGS}`
    )

    let emptyDescriptionError: unknown = null

    try {
      normalizeProductCopy({ description: "   ", tags: [], suggestedDiscountText: "10% OFF" })
    } catch (error) {
      emptyDescriptionError = error
    }

    assert(
      emptyDescriptionError instanceof AppError && emptyDescriptionError.statusCode === 503,
      "Una respuesta del modelo sin descripción se trata como falla del servicio (503)"
    )

    console.log("\n🎉 Todo OK: copiloto de IA del panel (ficha de producto)")
  } finally {
    // Solo se borra lo que creó este script: nada de vaciar colecciones enteras
    env.aiConfigured = true
    await User.deleteMany({ email: { $in: [adminEmail, regularEmail] } })
    server.close()
    await mongoose.disconnect()
  }
}

main().catch((error) => {
  console.error("\n💥 Falló la verificación:", error instanceof Error ? error.message : error)
  process.exit(1)
})
