// Validación de las órdenes de compra (Fase 2 / Paso 2B)

import { z } from "zod"
import { ORDER_STATUSES, PAYMENT_METHODS } from "../interfaces/Iorder"
import { DEFAULT_LIMIT, DEFAULT_PAGE, MAX_LIMIT } from "./productValidator"

export const MIN_BUYER_NAME_LENGTH = 2
export const MAX_BUYER_NAME_LENGTH = 120
export const MIN_PHONE_LENGTH = 6
export const MAX_PHONE_LENGTH = 40
export const MAX_NOTE_LENGTH = 300

// Los query params (y los form) llegan como string: se convierten a número.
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

// El número de calle puede llegar como número (1234) o como texto ("1234", "S/N")
const toText = (value: unknown): unknown => {
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  return value
}

const textField = <T extends z.ZodTypeAny>(schema: T): T =>
  z.preprocess(toText, schema) as unknown as T

// Mails normalizados (sin espacios y en minúsculas), igual que en el registro
const emailSchema = z.preprocess(
  (value) => (typeof value === "string" ? value.trim() : value),
  z
    .email("El email no es válido")
    .max(120, "El email es demasiado largo")
    .transform((value) => value.toLowerCase())
)

const buyerSchema = z.object({
  name: z
    .string("El nombre del comprador es obligatorio")
    .trim()
    .min(MIN_BUYER_NAME_LENGTH, `El nombre debe tener al menos ${MIN_BUYER_NAME_LENGTH} caracteres`)
    .max(MAX_BUYER_NAME_LENGTH, `El nombre no puede superar los ${MAX_BUYER_NAME_LENGTH} caracteres`),
  email: emailSchema,
  // Teléfono con formato libre (números, espacios, +, -, paréntesis y puntos)
  phone: z
    .string("El teléfono es obligatorio")
    .trim()
    .min(MIN_PHONE_LENGTH, `El teléfono debe tener al menos ${MIN_PHONE_LENGTH} caracteres`)
    .max(MAX_PHONE_LENGTH, `El teléfono no puede superar los ${MAX_PHONE_LENGTH} caracteres`)
    .regex(/^[+0-9().\s-]+$/, "El teléfono solo puede tener números, espacios y los signos + - ( ) .")
})

const shippingAddressSchema = z.object({
  street: z
    .string("La calle es obligatoria")
    .trim()
    .min(2, "La calle debe tener al menos 2 caracteres")
    .max(160, "La calle no puede superar los 160 caracteres"),
  number: textField(
    z
      .string("El número es obligatorio")
      .trim()
      .min(1, "El número es obligatorio")
      .max(20, "El número no puede superar los 20 caracteres")
  ),
  // Departamento / piso: opcional, un string vacío se guarda como null
  apartment: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    z
      .string("El departamento debe ser texto")
      .trim()
      .max(40, "El departamento no puede superar los 40 caracteres")
      .nullable()
      .optional()
  ),
  postalCode: textField(
    z
      .string("El código postal es obligatorio")
      .trim()
      .min(4, "El código postal debe tener al menos 4 caracteres")
      .max(10, "El código postal no puede superar los 10 caracteres")
  ),
  city: z
    .string("La ciudad es obligatoria")
    .trim()
    .min(2, "La ciudad debe tener al menos 2 caracteres")
    .max(80, "La ciudad no puede superar los 80 caracteres"),
  province: z
    .string("La provincia es obligatoria")
    .trim()
    .min(2, "La provincia debe tener al menos 2 caracteres")
    .max(80, "La provincia no puede superar los 80 caracteres")
})

// POST /orders -> { buyer, shippingAddress, paymentMethod, paymentId?, couponCode? }
// El estado inicial siempre es "pending": no se acepta en el body
export const createOrderSchema = z.object({
  buyer: buyerSchema,
  shippingAddress: shippingAddressSchema,
  paymentMethod: z.enum(
    PAYMENT_METHODS,
    "El método de pago debe ser mercadopago o transfer"
  ),
  // Id de la operación en la pasarela (opcional): "" o null se guardan como null
  paymentId: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    z
      .string("El paymentId debe ser texto")
      .trim()
      .max(120, "El paymentId no puede superar los 120 caracteres")
      .nullable()
      .optional()
  ),
  // Cupón del checkout (Fase 3 / Etapa 3B): opcional, "" o null = sin cupón.
  // El descuento y la vigencia se revalidan siempre contra la base en orderService
  couponCode: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    z
      .string("El cupón debe ser texto")
      .trim()
      .max(40, "El cupón no puede superar los 40 caracteres")
      .nullable()
      .optional()
  )
})

// PATCH /orders/:id/status -> { status, note? }
export const updateOrderStatusSchema = z.object({
  status: z.enum(
    ORDER_STATUSES,
    "El estado debe ser pending, paid, preparing, shipped, delivered o cancelled"
  ),
  note: z
    .string("La nota debe ser texto")
    .trim()
    .max(MAX_NOTE_LENGTH, `La nota no puede superar los ${MAX_NOTE_LENGTH} caracteres`)
    .optional()
})

const paginationSchema = z.object({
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

// GET /orders/my?page=&limit=
export const myOrdersQuerySchema = paginationSchema

// GET /orders?status=&page=&limit= (admin)
export const adminOrdersQuerySchema = paginationSchema.extend({
  status: z
    .enum(ORDER_STATUSES, "El estado debe ser pending, paid, preparing, shipped, delivered o cancelled")
    .optional()
})

export type CreateOrderInput = z.infer<typeof createOrderSchema>
export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>
export type MyOrdersQuery = z.infer<typeof myOrdersQuerySchema>
export type AdminOrdersQuery = z.infer<typeof adminOrdersQuerySchema>
