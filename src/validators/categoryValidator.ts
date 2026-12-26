import { z } from "zod"
import { SLUG_REGEX } from "../utils/slug"

const MAX_ORDER = 100_000

// multipart/form-data manda todos los campos como string: acá se convierten a número.
// Un string vacío se transforma en NaN para que falle la validación en lugar de
// convertirse silenciosamente en 0.
const toNumber = (value: unknown): unknown => {
  if (typeof value === "string") {
    const trimmed = value.trim()
    return trimmed === "" ? Number.NaN : Number(trimmed)
  }
  return value
}

// Los checkbox del form viajan como "true"/"false"/"on"/"1"
const toBoolean = (value: unknown): unknown => {
  if (typeof value === "boolean") return value

  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase()

    if (["true", "1", "on", "si", "sí", "yes"].includes(normalized)) return true
    if (["false", "0", "off", "no"].includes(normalized)) return false
  }

  return value
}

// z.preprocess tipa la salida como "unknown": se castea al schema interno para que
// z.infer() devuelva el tipo real (number / boolean) después de la conversión
const numberField = <T extends z.ZodTypeAny>(schema: T): T =>
  z.preprocess(toNumber, schema) as unknown as T

const booleanField = <T extends z.ZodTypeAny>(schema: T): T =>
  z.preprocess(toBoolean, schema) as unknown as T

export const categorySchema = z.object({
  name: z
    .string("El nombre es obligatorio")
    .trim()
    .min(2, "El nombre debe tener al menos 2 caracteres")
    .max(60, "El nombre no puede superar los 60 caracteres"),
  // Si no se envía se genera a partir del nombre
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .max(80, "El slug no puede superar los 80 caracteres")
    .regex(SLUG_REGEX, "El slug solo puede tener minúsculas, números y guiones")
    .optional(),
  description: z
    .string()
    .trim()
    .max(500, "La descripción no puede superar los 500 caracteres")
    .optional(),
  image: z.string().trim().max(300, "La imagen no puede superar los 300 caracteres").optional(),
  // Id de la categoría padre (Mongo ObjectId). null = sin padre (categoría raíz)
  parent: z
    .string()
    .trim()
    .regex(/^[a-f\d]{24}$/i, "El id de la categoría padre no es válido")
    .nullable()
    .optional(),
  order: numberField(
    z
      .number("El orden debe ser un número")
      .int("El orden debe ser un número entero")
      .min(0, "El orden no puede ser negativo")
      .max(MAX_ORDER, "El orden es demasiado alto")
      .optional()
  ),
  active: booleanField(z.boolean("El campo active debe ser verdadero o falso").optional())
})

export const createCategorySchema = categorySchema
export const updateCategorySchema = categorySchema.partial()

export type CategoryInput = z.infer<typeof categorySchema>
