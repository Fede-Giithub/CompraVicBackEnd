// Validación de las reseñas de productos (Fase 1 / Etapa 1C)

import { z } from "zod"
import { DEFAULT_LIMIT, DEFAULT_PAGE, MAX_LIMIT } from "./productValidator"

export const MIN_REVIEW_RATING = 1
export const MAX_REVIEW_RATING = 5
export const MAX_REVIEW_COMMENT_LENGTH = 500

// El rating puede llegar como string ("5") desde un form: se convierte a número.
// Un string vacío se transforma en NaN para que falle la validación en lugar de
// convertirse silenciosamente en 0.
const toNumber = (value: unknown): unknown => {
  if (typeof value === "string") {
    const trimmed = value.trim()
    return trimmed === "" ? Number.NaN : Number(trimmed)
  }
  return value
}

// z.preprocess tipa la salida como "unknown": se castea al schema interno para
// que z.infer() devuelva el tipo real (number) después de la conversión
const numberField = <T extends z.ZodTypeAny>(schema: T): T =>
  z.preprocess(toNumber, schema) as unknown as T

const ratingSchema = numberField(
  z
    .number("El rating es obligatorio")
    .int("El rating debe ser un número entero")
    .min(MIN_REVIEW_RATING, `El rating debe estar entre ${MIN_REVIEW_RATING} y ${MAX_REVIEW_RATING}`)
    .max(MAX_REVIEW_RATING, `El rating debe estar entre ${MIN_REVIEW_RATING} y ${MAX_REVIEW_RATING}`)
)

const commentSchema = z
  .string("El comentario debe ser texto")
  .trim()
  .max(MAX_REVIEW_COMMENT_LENGTH, `El comentario no puede superar los ${MAX_REVIEW_COMMENT_LENGTH} caracteres`)

// POST /products/:id/reviews -> { rating, comment? }
export const createReviewSchema = z.object({
  rating: ratingSchema,
  // El comentario es opcional: se puede puntuar sin escribir nada
  comment: commentSchema.optional()
})

// PATCH /reviews/:id -> al menos uno de los dos campos
export const updateReviewSchema = z
  .object({
    rating: ratingSchema.optional(),
    comment: commentSchema.optional()
  })
  .refine((data) => data.rating !== undefined || data.comment !== undefined, {
    message: "No se enviaron campos para actualizar",
    path: ["rating"]
  })

// GET /products/:id/reviews?page=&limit=
export const reviewQuerySchema = z.object({
  page: numberField(
    z
      .number("La página debe ser un número")
      .int("La página debe ser un número entero")
      .min(1, "La página debe ser mayor o igual a 1")
      .default(DEFAULT_PAGE)
  ),
  limit: numberField(
    z
      .number("El límite debe ser un número")
      .int("El límite debe ser un número entero")
      .min(1, "El límite debe ser mayor o igual a 1")
      .max(MAX_LIMIT, `El límite no puede superar ${MAX_LIMIT}`)
      .default(DEFAULT_LIMIT)
  )
})

export type CreateReviewInput = z.infer<typeof createReviewSchema>
export type UpdateReviewInput = z.infer<typeof updateReviewSchema>
export type ReviewQuery = z.infer<typeof reviewQuerySchema>
