// Copiloto de IA para el panel de administración (Fase 4 / Etapa 4C)
//
// generateProductCopy usa el LLM configurado (OpenRouter, el mismo del
// asistente) para redactar la ficha que el admin autocompleta al crear un
// producto: descripción, tags y un texto de descuento sugerido.
//
// La respuesta del modelo se pide como JSON estructurado (generateObject con un
// schema de Zod) y se normaliza antes de devolverla: el contrato de salida es
// siempre { description, tags, suggestedDiscountText }.
//
// Si la API externa falla o devuelve algo inutilizable, se responde 503 con un
// mensaje amigable (igual que el chat del asistente).

import { generateObject } from "ai"
import { z } from "zod"
import openrouter from "../config/configai"
import env from "../config/env"
import AppError from "../errors/AppError"
import type { ProductCopyRequestInput } from "../validators/adminAiValidator"

// Tope de tokens de la respuesta: son tres campos cortos
const MAX_COPY_TOKENS = 700

// Topes de lo que se devuelve al front: si el modelo se pasa, se recorta
export const MAX_COPY_DESCRIPTION_LENGTH = 1200
export const MAX_COPY_TAGS = 8
export const MAX_COPY_TAG_LENGTH = 30
export const MAX_COPY_DISCOUNT_TEXT_LENGTH = 80

// Texto de descuento cuando el modelo no propone ninguno (no inventa un número)
export const DEFAULT_SUGGESTED_DISCOUNT_TEXT = "Oferta especial"

// Respuesta amigable cuando la API externa no responde bien
export const PRODUCT_COPY_UNAVAILABLE_MESSAGE =
  "El copiloto de IA no está disponible en este momento. Intentá nuevamente en unos minutos."

// Lo que se devuelve al front: listo para autocompletar el formulario del panel
export interface ProductCopyResult {
  description: string
  tags: string[]
  suggestedDiscountText: string
}

// Lo que se le pide al modelo. Los topes son laxos a propósito: el modelo a
// veces se pasa y conviene normalizar después en vez de que falle la generación.
const productCopySchema = z.object({
  description: z
    .string()
    .describe("Descripción del producto en español, de 2 a 4 oraciones (hasta 600 caracteres)"),
  tags: z
    .array(z.string())
    .describe("Entre 3 y 6 etiquetas cortas, en minúsculas, sin repetir ni inventar marcas"),
  suggestedDiscountText: z
    .string()
    .describe("Texto corto de descuento sugerido, por ejemplo '10% OFF' (sin inventar precios)")
})

const SYSTEM_PROMPT = `Sos un redactor de fichas de producto para CompraVic, una tienda online argentina.
Escribí siempre en español rioplatense, con tono profesional y cercano.
Completá los tres campos pedidos:
- description: entre 2 y 4 oraciones (hasta 600 caracteres) que expliquen qué es el producto y para quién sirve. No inventes especificaciones técnicas, medidas, certificaciones ni stock: usá solo el nombre, la categoría y las keywords.
- tags: entre 3 y 6 etiquetas cortas, en minúsculas y sin repetir, útiles para filtrar en el catálogo (por ejemplo "gamer", "inalámbrico", "oferta").
- suggestedDiscountText: un texto corto (hasta 60 caracteres) para promocionar un descuento, por ejemplo "10% OFF" o "15% de descuento por tiempo limitado". No inventes precios.`

// Texto limpio: un solo espacio entre palabras y sin comillas envolventes que a
// veces agrega el modelo
const cleanText = (value: unknown): string => {
  if (typeof value !== "string") return ""

  return value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'«»]+|["'«»]+$/g, "")
    .trim()
}

const buildPrompt = ({ name, category, keywords }: ProductCopyRequestInput): string => {
  const keywordLine = keywords.length > 0 ? keywords.join(", ") : "(sin keywords)"

  return `Producto: ${name}
Categoría: ${category}
Keywords: ${keywordLine}`
}

// Deja la respuesta del modelo dentro del contrato: textos recortados, tags
// normalizados (minúsculas, sin vacíos y sin repetir) y una descripción no vacía
export const normalizeProductCopy = (raw: {
  description?: unknown
  tags?: unknown
  suggestedDiscountText?: unknown
}): ProductCopyResult => {
  const description = cleanText(raw.description).slice(0, MAX_COPY_DESCRIPTION_LENGTH)

  // Sin descripción no hay nada que autocompletar: se trata como una falla del modelo
  if (!description) {
    throw AppError.unavailable(PRODUCT_COPY_UNAVAILABLE_MESSAGE)
  }

  const tags: string[] = []
  const seen = new Set<string>()
  const rawTags = Array.isArray(raw.tags) ? raw.tags : []

  for (const rawTag of rawTags) {
    const tag = cleanText(rawTag).toLowerCase().slice(0, MAX_COPY_TAG_LENGTH)

    if (!tag || seen.has(tag)) continue

    seen.add(tag)
    tags.push(tag)

    if (tags.length >= MAX_COPY_TAGS) break
  }

  const discountText = cleanText(raw.suggestedDiscountText).slice(0, MAX_COPY_DISCOUNT_TEXT_LENGTH)

  return {
    description,
    tags,
    suggestedDiscountText: discountText || DEFAULT_SUGGESTED_DISCOUNT_TEXT
  }
}

// Genera la ficha del producto con el modelo configurado (OpenRouter)
export const generateProductCopy = async (input: ProductCopyRequestInput): Promise<ProductCopyResult> => {
  try {
    const { object } = await generateObject({
      model: openrouter(env.OPENROUTER_MODEL),
      schema: productCopySchema,
      schemaName: "ProductCopy",
      schemaDescription: "Ficha de producto lista para autocompletar el formulario del panel",
      system: SYSTEM_PROMPT,
      prompt: buildPrompt(input),
      maxOutputTokens: MAX_COPY_TOKENS,
      temperature: 0.4
    })

    return normalizeProductCopy(object)
  } catch (error) {
    console.error(
      "❌ Error al generar la ficha del producto con IA:",
      error instanceof Error ? error.message : error
    )

    throw AppError.unavailable(PRODUCT_COPY_UNAVAILABLE_MESSAGE)
  }
}
