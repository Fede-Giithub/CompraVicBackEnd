import { z } from "zod"
import { booleanField, limitField, numberField, pageField } from "../utils/zodFields"

// ---- Cupones (Fase 3 / Etapa 3B) ----

export const COUPON_TYPES = ["percent", "fixed"] as const

const COUPON_CODE_REGEX = /^[A-Z0-9_-]+$/
const MAX_COUPON_VALUE = 100_000_000
const MAX_MIN_PURCHASE = 100_000_000
const MAX_USES = 1_000_000

// El código se normaliza a mayúsculas antes de validar: "verano10" -> "VERANO10"
const couponCodeField = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toUpperCase() : value),
  z
    .string("El código es obligatorio")
    .min(3, "El código debe tener al menos 3 caracteres")
    .max(40, "El código no puede superar los 40 caracteres")
    .regex(COUPON_CODE_REGEX, "El código solo puede tener letras, números, guiones y guion bajo")
)

// Las fechas pueden llegar como ISO string, timestamp o Date. Se convierten a Date
// solo si son string/number: null o "" tienen que fallar (new Date(null) daría 1970)
const toDate = (value: unknown): unknown => {
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value)

    return Number.isNaN(parsed.getTime()) ? value : parsed
  }

  return value
}

const dateField = z.preprocess(toDate, z.date("La fecha no es válida"))

const couponSchema = z.object({
  code: couponCodeField,
  type: z.enum(COUPON_TYPES, "El tipo debe ser percent o fixed"),
  value: numberField(
    z
      .number("El valor es obligatorio")
      .gt(0, "El valor debe ser mayor a 0")
      .max(MAX_COUPON_VALUE, "El valor es demasiado alto")
  ),
  // Compra mínima: si no se envía queda en 0 (sin mínimo)
  minPurchase: numberField(
    z
      .number("La compra mínima debe ser un número")
      .min(0, "La compra mínima no puede ser negativa")
      .max(MAX_MIN_PURCHASE, "La compra mínima es demasiado alta")
      .optional()
  ),
  // null = sin tope de usos ("" también se interpreta como null)
  maxUses: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    numberField(
      z
        .number("El máximo de usos debe ser un número")
        .int("El máximo de usos debe ser un número entero")
        .min(1, "El máximo de usos debe ser al menos 1")
        .max(MAX_USES, "El máximo de usos es demasiado alto")
        .nullable()
        .optional()
    )
  ),
  // Si no se envía, el cupón arranca vigente en el momento de crearlo
  validFrom: dateField.optional(),
  validTo: dateField,
  active: booleanField(z.boolean("El campo active debe ser verdadero o falso").optional())
})

// Reglas que solo se pueden chequear con todos los campos juntos
export const createCouponSchema = couponSchema.superRefine((data, ctx) => {
  if (data.type === "percent" && data.value > 100) {
    ctx.addIssue({
      code: "custom",
      message: "Un cupón porcentual no puede superar el 100%",
      path: ["value"]
    })
  }

  if (data.validTo <= (data.validFrom ?? new Date())) {
    ctx.addIssue({
      code: "custom",
      message: "La fecha de fin debe ser posterior a la de inicio",
      path: ["validTo"]
    })
  }
})

// En la edición el controller valida las reglas cruzadas contra el cupón guardado
// (merge parcial), porque acá solo viene lo que se envía
export const updateCouponSchema = couponSchema.partial()

// GET /admin/coupons?q=&active=&page=&limit=
export const adminCouponsQuerySchema = z.object({
  q: z.string().trim().max(100, "La búsqueda es demasiado larga").optional(),
  active: booleanField(z.boolean("El filtro active debe ser verdadero o falso").optional()),
  page: pageField,
  limit: limitField
})

// POST /coupons/validate -> { code, subtotal }
export const validateCouponSchema = z.object({
  code: couponCodeField,
  subtotal: numberField(
    z
      .number("El subtotal es obligatorio")
      .min(0, "El subtotal no puede ser negativo")
      .max(MAX_COUPON_VALUE, "El subtotal es demasiado alto")
  )
})

export type CouponInput = z.infer<typeof couponSchema>
export type CreateCouponInput = z.infer<typeof createCouponSchema>
export type UpdateCouponInput = z.infer<typeof updateCouponSchema>
export type AdminCouponsQuery = z.infer<typeof adminCouponsQuerySchema>
export type ValidateCouponInput = z.infer<typeof validateCouponSchema>
