// Validación del carrito de compras (Fase 2 / Paso 2A)

import { Types } from "mongoose"
import { z } from "zod"

export const MIN_CART_QUANTITY = 1
// Tope por producto para que un carrito no pueda pedir cantidades absurdas
export const MAX_CART_QUANTITY = 999

// Id de sesión del invitado: lo genera el front y viaja en el header x-session-id
// (o en el body de POST /cart/merge). Solo acepta caracteres seguros en URLs/headers.
export const CART_SESSION_ID_REGEX = /^[A-Za-z0-9._:-]{8,80}$/
export const CART_SESSION_ID_MESSAGE =
  "El sessionId debe tener entre 8 y 80 caracteres (letras, números, . _ : -)"

export const cartSessionIdSchema = z
  .string("El sessionId es obligatorio")
  .trim()
  .regex(CART_SESSION_ID_REGEX, CART_SESSION_ID_MESSAGE)

// El id del producto se valida antes de tocar la base para responder 400 y no 500
export const cartProductIdSchema = z
  .string("El id del producto es obligatorio")
  .trim()
  .refine((value) => Types.ObjectId.isValid(value), "ID de producto inválido")

// La cantidad puede llegar como string ("2") desde un form: se convierte a número.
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

// POST /cart/items -> { productId, quantity }
export const addCartItemSchema = z.object({
  productId: cartProductIdSchema,
  // Si no se envía, se agrega una unidad
  quantity: numberField(
    z
      .number("La cantidad debe ser un número")
      .int("La cantidad debe ser un número entero")
      .min(MIN_CART_QUANTITY, `La cantidad debe ser mayor o igual a ${MIN_CART_QUANTITY}`)
      .max(MAX_CART_QUANTITY, `La cantidad no puede superar ${MAX_CART_QUANTITY}`)
      .default(MIN_CART_QUANTITY)
  )
})

// PATCH /cart/items/:productId -> { quantity } (0 = eliminar el ítem)
export const updateCartItemSchema = z.object({
  quantity: numberField(
    z
      .number("La cantidad es obligatoria")
      .int("La cantidad debe ser un número entero")
      .min(0, "La cantidad no puede ser negativa")
      .max(MAX_CART_QUANTITY, `La cantidad no puede superar ${MAX_CART_QUANTITY}`)
  )
})

// POST /cart/merge -> { sessionId }
export const mergeCartSchema = z.object({
  sessionId: cartSessionIdSchema
})

export type AddCartItemInput = z.infer<typeof addCartItemSchema>
export type UpdateCartItemInput = z.infer<typeof updateCartItemSchema>
export type MergeCartInput = z.infer<typeof mergeCartSchema>
