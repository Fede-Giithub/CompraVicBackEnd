import { z } from "zod"

// Helpers para validar datos que llegan como string (query params, multipart/form-data)
// pero representan números o booleanos. Se comparten entre validadores para no
// repetir la misma conversión en cada uno.

// Un string vacío se transforma en NaN para que falle la validación en lugar de
// convertirse silenciosamente en 0 (como pasaba antes con Number("")).
export const toNumber = (value: unknown): unknown => {
  if (typeof value === "string") {
    const trimmed = value.trim()
    return trimmed === "" ? Number.NaN : Number(trimmed)
  }
  return value
}

// Los checkbox del form viajan como "true"/"false"/"on"/"1"
export const toBoolean = (value: unknown): unknown => {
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
export const numberField = <T extends z.ZodTypeAny>(schema: T): T =>
  z.preprocess(toNumber, schema) as unknown as T

export const booleanField = <T extends z.ZodTypeAny>(schema: T): T =>
  z.preprocess(toBoolean, schema) as unknown as T

// ---- Paginación estándar de los listados (?page= &limit=) ----

export const DEFAULT_PAGE = 1
export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 100

export const pageField = numberField(
  z
    .number("La página debe ser un número")
    .int("La página debe ser un número entero")
    .min(1, "La página debe ser mayor o igual a 1")
    .default(DEFAULT_PAGE)
)

export const limitField = numberField(
  z
    .number("El límite debe ser un número")
    .int("El límite debe ser un número entero")
    .min(1, "El límite debe ser mayor o igual a 1")
    .max(MAX_LIMIT, `El límite no puede superar ${MAX_LIMIT}`)
    .default(DEFAULT_LIMIT)
)
