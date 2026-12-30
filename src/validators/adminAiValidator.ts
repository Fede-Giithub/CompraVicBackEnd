// Validación del copiloto de IA para el panel (Fase 4 / Etapa 4C)
//
// POST /admin/ai/generate-product-copy  body: { name, category, keywords? }

import { z } from "zod"

// Topes de los campos: el texto viaja al modelo, así que se acota lo que escribe el admin
export const MAX_PRODUCT_COPY_NAME_LENGTH = 160
export const MAX_PRODUCT_COPY_CATEGORY_LENGTH = 80
export const MAX_PRODUCT_COPY_KEYWORDS = 20
export const MAX_PRODUCT_COPY_KEYWORD_LENGTH = 40

// keywords: acepta un texto separado por comas ("gamer, rgb, 16gb") o un array
// de strings. Si no viene (o viene null) la lista queda vacía.
const splitKeywords = (value: unknown): unknown => {
  if (value === undefined || value === null) return []
  if (typeof value === "string") return value.split(",")
  return value
}

// Saca vacíos y repetidos (comparando sin distinguir mayúsculas) y conserva la
// primera forma en que apareció cada keyword
const dedupeKeywords = (list: string[]): string[] => {
  const seen = new Set<string>()
  const keywords: string[] = []

  for (const raw of list) {
    const keyword = raw.trim()
    const key = keyword.toLowerCase()

    if (!keyword || seen.has(key)) continue

    seen.add(key)
    keywords.push(keyword)
  }

  return keywords
}

export const productCopyRequestSchema = z.object({
  name: z
    .string("El nombre es obligatorio")
    .trim()
    .min(2, "El nombre debe tener al menos 2 caracteres")
    .max(
      MAX_PRODUCT_COPY_NAME_LENGTH,
      `El nombre no puede superar los ${MAX_PRODUCT_COPY_NAME_LENGTH} caracteres`
    ),
  category: z
    .string("La categoría es obligatoria")
    .trim()
    .min(1, "La categoría es obligatoria")
    .max(
      MAX_PRODUCT_COPY_CATEGORY_LENGTH,
      `La categoría no puede superar los ${MAX_PRODUCT_COPY_CATEGORY_LENGTH} caracteres`
    ),
  keywords: z.preprocess(
    splitKeywords,
    z
      .array(
        z
          .string("Cada keyword debe ser un texto")
          .trim()
          .max(
            MAX_PRODUCT_COPY_KEYWORD_LENGTH,
            `Cada keyword no puede superar los ${MAX_PRODUCT_COPY_KEYWORD_LENGTH} caracteres`
          ),
        { error: "Las keywords deben ser un texto separado por comas o una lista de textos" }
      )
      .max(MAX_PRODUCT_COPY_KEYWORDS, `No se pueden enviar más de ${MAX_PRODUCT_COPY_KEYWORDS} keywords`)
      .transform(dedupeKeywords)
  )
})

export type ProductCopyRequestInput = z.infer<typeof productCopyRequestSchema>
