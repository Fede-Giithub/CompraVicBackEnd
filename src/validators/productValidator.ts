import { z } from "zod"
import { MAX_PRODUCT_IMAGES } from "../constants"
import { SLUG_REGEX } from "../utils/slug"

const MAX_PRICE = 100_000_000
const MAX_STOCK = 1_000_000
const MAX_IMAGE_ORDER = 100_000
const MAX_TAGS = 20

// ---- Paginación, orden y búsqueda del catálogo (Fase 1 / Etapa 1B) ----

// Órdenes permitidos en GET /products (y en el listado del panel)
export const PRODUCT_SORT_VALUES = ["price", "-price", "createdAt", "-createdAt", "name"] as const
export type ProductSort = (typeof PRODUCT_SORT_VALUES)[number]

export const DEFAULT_PAGE = 1
export const DEFAULT_LIMIT = 12
export const MAX_LIMIT = 50
export const DEFAULT_SORT: ProductSort = "-createdAt"

// Autocomplete (GET /products/suggestions): mínimo 2 caracteres y hasta 8 sugerencias
export const MIN_SUGGESTIONS_QUERY_LENGTH = 2
export const DEFAULT_SUGGESTIONS_LIMIT = 6
export const MAX_SUGGESTIONS_LIMIT = 8

// multipart/form-data manda todos los campos como string: acá se convierten a número.
// Un string vacío se transforma en NaN para que falle la validación en lugar de
// convertirse silenciosamente en 0 (como pasaba antes con Number("")).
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

// tags: acepta un array, una lista separada por comas ("gamer, oferta") o un JSON array
export const parseRawTags = (value: unknown): string[] | undefined => {
  if (value === undefined || value === null) return undefined

  let raw: unknown = value

  if (typeof value === "string") {
    const trimmed = value.trim()

    if (trimmed === "") return []

    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed)
        raw = Array.isArray(parsed) ? parsed : trimmed.split(",")
      } catch {
        raw = trimmed.split(",")
      }
    } else {
      raw = trimmed.split(",")
    }
  }

  if (!Array.isArray(raw)) return undefined

  const normalized = raw
    .filter((tag): tag is string => typeof tag === "string")
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean)

  return [...new Set(normalized)].slice(0, MAX_TAGS)
}

export const productImageSchema = z.object({
  url: z
    .string("La URL de la imagen es obligatoria")
    .trim()
    .min(1, "La URL de la imagen es obligatoria")
    .max(300, "La URL de la imagen no puede superar los 300 caracteres"),
  alt: z
    .string("El texto alternativo debe ser texto")
    .trim()
    .max(160, "El texto alternativo no puede superar los 160 caracteres")
    .optional(),
  order: numberField(
    z
      .number()
      .int("El orden de la imagen debe ser un número entero")
      .min(0, "El orden de la imagen no puede ser negativo")
      .max(MAX_IMAGE_ORDER, "El orden de la imagen es demasiado alto")
      .default(0)
  )
})

const productSchema = z.object({
  name: z
    .string("El nombre es obligatorio")
    .trim()
    .min(2, "El nombre debe tener al menos 2 caracteres")
    .max(120, "El nombre no puede superar los 120 caracteres"),
  // Si no se envía se genera a partir del nombre
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .max(120, "El slug no puede superar los 120 caracteres")
    .regex(SLUG_REGEX, "El slug solo puede tener minúsculas, números y guiones")
    .optional(),
  sku: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    z
      .string("El SKU debe ser texto")
      .trim()
      .max(40, "El SKU no puede superar los 40 caracteres")
      .regex(/^[A-Za-z0-9._-]+$/, "El SKU solo puede tener letras, números, puntos, guiones y guion bajo")
      .nullable()
      .optional()
  ),
  description: z
    .string("La descripción es obligatoria")
    .trim()
    .min(2, "La descripción debe tener al menos 2 caracteres")
    .max(2000, "La descripción no puede superar los 2000 caracteres"),
  price: numberField(
    z
      .number("El precio es obligatorio")
      .min(10, "El valor debe ser mayor a 10")
      .max(MAX_PRICE, "El precio es demasiado alto")
  ),
  // Precio de oferta: opcional y siempre menor al precio de lista ("" o null = sin oferta)
  discountPrice: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : toNumber(value)),
    z
      .number("El precio de oferta debe ser un número")
      .min(0, "El precio de oferta no puede ser negativo")
      .max(MAX_PRICE, "El precio de oferta es demasiado alto")
      .nullable()
      .optional()
  ),
  // Puede ser el ObjectId, el slug o el nombre de la categoría: el controller la resuelve
  category: z
    .string("La categoría es obligatoria")
    .trim()
    .min(1, "La categoría es obligatoria")
    .max(80, "El identificador de la categoría es demasiado largo"),
  // min 0 (antes era positive()): no se podía guardar un producto sin stock
  stock: numberField(
    z
      .number("El stock es obligatorio")
      .int("El stock debe ser un número entero")
      .min(0, "El stock no puede ser negativo")
      .max(MAX_STOCK, "El stock es demasiado alto")
  ),
  images: z
    .array(productImageSchema)
    .max(MAX_PRODUCT_IMAGES, `Un producto no puede tener más de ${MAX_PRODUCT_IMAGES} imágenes`)
    .optional(),
  tags: z.preprocess(
    parseRawTags,
    z.array(z.string()).max(MAX_TAGS, `Un producto no puede tener más de ${MAX_TAGS} tags`).optional()
  ),
  featured: booleanField(z.boolean("El campo featured debe ser verdadero o falso").optional()),
  active: booleanField(z.boolean("El campo active debe ser verdadero o falso").optional())
})

export const createProductSchema = productSchema.superRefine((data, ctx) => {
  if (data.discountPrice !== undefined && data.discountPrice !== null && data.discountPrice >= data.price) {
    ctx.addIssue({
      code: "custom",
      message: "El precio de oferta debe ser menor que el precio",
      path: ["discountPrice"]
    })
  }
})

// El controller además valida discountPrice contra el precio guardado (merge parcial)
export const updateProductSchema = productSchema.partial()

// Filtros comunes a GET /products y GET /products/admin/all (los query params
// siempre llegan como string). No incluye paginación: el panel lista todo.
const productFiltersSchema = z.object({
  name: z.string().trim().max(100, "El filtro name es demasiado largo").optional(),
  // Búsqueda de texto libre: usa el índice text (name, description, tags)
  q: z
    .string()
    .trim()
    .min(1, "La búsqueda no puede estar vacía")
    .max(100, "La búsqueda es demasiado larga")
    .optional(),
  // Acepta el slug, el nombre o el ObjectId de la categoría
  category: z.string().trim().max(80, "El filtro category es demasiado largo").optional(),
  stock: numberField(z.number().int().min(0, "El filtro stock no puede ser negativo")).optional(),
  // true = solo productos con stock > 0
  inStock: booleanField(z.boolean("El filtro inStock debe ser verdadero o falso").optional()),
  minPrice: numberField(z.number().min(0, "El filtro minPrice no puede ser negativo")).optional(),
  maxPrice: numberField(z.number().min(0, "El filtro maxPrice no puede ser negativo")).optional(),
  featured: booleanField(z.boolean("El filtro featured debe ser verdadero o falso").optional()),
  // tags: "gamer,oferta", JSON array o repetido (?tags=a&tags=b) -> productos con alguna
  tags: z.preprocess(
    parseRawTags,
    z
      .array(z.string().max(40, "Cada tag no puede superar los 40 caracteres"))
      .max(MAX_TAGS, `No se pueden filtrar más de ${MAX_TAGS} tags`)
      .optional()
  )
})

const refinePriceRange = (query: { minPrice?: number; maxPrice?: number }): boolean =>
  query.minPrice === undefined || query.maxPrice === undefined || query.minPrice <= query.maxPrice

const PRICE_RANGE_ISSUE = { message: "minPrice no puede ser mayor que maxPrice", path: ["minPrice"] }

// GET /products: filtros + paginación (page/limit) + orden (sort)
export const productQuerySchema = productFiltersSchema
  .extend({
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
    ),
    sort: z.enum(PRODUCT_SORT_VALUES, "El orden debe ser price, -price, createdAt, -createdAt o name").default(
      DEFAULT_SORT
    )
  })
  .refine(refinePriceRange, PRICE_RANGE_ISSUE)

// GET /products/admin/all: mismos filtros, sin paginación (el panel necesita todo)
export const adminProductQuerySchema = productFiltersSchema
  .extend({
    sort: z.enum(PRODUCT_SORT_VALUES, "El orden debe ser price, -price, createdAt, -createdAt o name").optional()
  })
  .refine(refinePriceRange, PRICE_RANGE_ISSUE)

// GET /products/suggestions?q=... : autocomplete, mínimo 2 caracteres
export const productSuggestionsQuerySchema = z.object({
  q: z
    .string("La búsqueda (q) es obligatoria")
    .trim()
    .min(MIN_SUGGESTIONS_QUERY_LENGTH, `La búsqueda debe tener al menos ${MIN_SUGGESTIONS_QUERY_LENGTH} caracteres`)
    .max(100, "La búsqueda es demasiado larga"),
  limit: numberField(
    z
      .number("El límite debe ser un número")
      .int("El límite debe ser un número entero")
      .min(1, "El límite debe ser mayor o igual a 1")
      .max(MAX_SUGGESTIONS_LIMIT, `El límite no puede superar ${MAX_SUGGESTIONS_LIMIT}`)
      .default(DEFAULT_SUGGESTIONS_LIMIT)
  )
})

export type ProductInput = z.infer<typeof productSchema>
export type ProductFilters = z.infer<typeof productFiltersSchema>
export type ProductQuery = z.infer<typeof productQuerySchema>
export type AdminProductQuery = z.infer<typeof adminProductQuerySchema>
export type ProductSuggestionsQuery = z.infer<typeof productSuggestionsQuerySchema>
export type ProductImageInput = z.infer<typeof productImageSchema>
