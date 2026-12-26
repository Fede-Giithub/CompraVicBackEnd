// Migración del catálogo (Fase 1 / Etapa 1A)
//
// Qué hace, en este orden:
//   1. Detecta las categorías a partir del texto que tenían los productos
//      (category era un string: "Periféricos", "Muebles", "mueble", ...)
//      y las crea si no existen. Los singulares/plurales se consolidan
//      ("Muebles" y "mueble" -> una sola categoría "Muebles").
//   2. Pasa cada producto a la nueva estructura:
//        - category: string -> ObjectId de la categoría
//        - image: string     -> images: [{ url, alt, order }]
//        - genera slug único (y un SKU provisorio si no tiene)
//        - completa tags, featured, active, deletedAt y el descuento
//   3. Verifica/crea los índices de ambos modelos.
//
// Es idempotente: se puede correr las veces que haga falta. No borra productos
// ni campos viejos (el `image` original queda en el documento, simplemente el
// modelo ya no lo usa).
//
// Uso:
//   npm run migrate:catalog              -> aplica los cambios
//   npm run migrate:catalog -- --dry-run -> solo informa, no escribe nada

import mongoose, { Types } from "mongoose"
import env from "../config/env"
import { NO_IMAGE_FILENAME } from "../constants"
import { IProductImage } from "../interfaces/Iproduct"
import Category from "../model/CategoryModel"
import Product from "../model/ProductModel"
import { escapeRegex } from "../utils/escapeRegex"
import { computeDiscountPercent } from "../utils/pricing"
import { generateUniqueSlug, SLUG_REGEX, slugify } from "../utils/slug"

const DRY_RUN = process.argv.includes("--dry-run")

// Documento tal como está en la base antes de la migración (category e image son texto)
interface LegacyProduct {
  _id: Types.ObjectId
  name?: string
  slug?: unknown
  sku?: unknown
  description?: unknown
  stock?: unknown
  category?: unknown
  price?: unknown
  discountPrice?: unknown
  discountPercent?: unknown
  image?: unknown
  images?: unknown
  tags?: unknown
  featured?: unknown
  active?: unknown
  deletedAt?: unknown
  createdAt?: Date
  updatedAt?: Date
}

const FALLBACK_CATEGORY = "Sin categoría"

// Clave para agrupar variantes de una misma categoría: "Muebles" y "mueble"
// tienen la misma clave ("mueble"). Solo saca la "s" final, es suficiente para
// los datos que hay y no rompe nombres como "Hardware" o "Audio".
const categoryKey = (raw: string): string => {
  const base = slugify(raw)

  if (base.length > 3 && base.endsWith("s")) return base.slice(0, -1)

  return base
}

// De todas las variantes de una categoría elige el nombre a mostrar: la más
// repetida; si empatan, la forma plural y más larga ("Muebles" antes que "mueble")
const resolveCategoryName = (rawNames: string[]): string => {
  const counts = new Map<string, number>()

  for (const raw of rawNames) {
    const name = raw.trim().replace(/\s+/g, " ")

    if (!name) continue

    counts.set(name, (counts.get(name) ?? 0) + 1)
  }

  const isPlural = (value: string): number => (value.trim().endsWith("s") ? 1 : 0)

  const [winner] = [...counts.entries()].sort(
    (a, b) =>
      b[1] - a[1] ||
      isPlural(b[0]) - isPlural(a[0]) ||
      b[0].length - a[0].length ||
      a[0].localeCompare(b[0])
  )

  const name = winner?.[0] ?? FALLBACK_CATEGORY

  return name.charAt(0).toUpperCase() + name.slice(1)
}

const findOrCreateCategory = async (name: string, order: number): Promise<Types.ObjectId> => {
  const slug = slugify(name)

  const existing = await Category.findOne({
    $or: [{ slug }, { name: new RegExp(`^${escapeRegex(name)}$`, "i") }]
  }).lean()

  if (existing) return existing._id

  const uniqueSlug = await generateUniqueSlug(name, async (candidate) =>
    Boolean(await Category.exists({ slug: candidate }))
  )

  if (DRY_RUN) {
    console.log(`   [dry-run] se crearía la categoría "${name}" (slug: ${uniqueSlug})`)
    return new Types.ObjectId()
  }

  const created = await Category.create({
    name,
    slug: uniqueSlug,
    description: "",
    order,
    active: true
  })

  console.log(`   ✨ Categoría creada: ${name} (slug: ${uniqueSlug})`)

  return created._id
}

const toNumber = (value: unknown, fallback = 0): number => {
  const parsed = typeof value === "number" ? value : Number(value)

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

// Product.image (texto) -> images[]. Ignora el placeholder histórico y las cadenas vacías
const resolveImages = (product: LegacyProduct, name: string): IProductImage[] => {
  if (Array.isArray(product.images) && product.images.length > 0) {
    return (product.images as unknown[])
      .map((item, index) => {
        if (typeof item === "string") {
          return { url: item.trim(), alt: name, order: index }
        }

        const obj = (item ?? {}) as { url?: unknown; alt?: unknown; order?: unknown }

        return {
          url: typeof obj.url === "string" ? obj.url.trim() : "",
          alt: typeof obj.alt === "string" && obj.alt.trim() ? obj.alt.trim() : name,
          order: typeof obj.order === "number" ? obj.order : index
        }
      })
      .filter((image) => image.url !== "")
      .map((image, index) => ({ ...image, order: index }))
  }

  const legacyImage = typeof product.image === "string" ? product.image.trim() : ""

  if (!legacyImage || legacyImage === NO_IMAGE_FILENAME) return []

  return [{ url: legacyImage, alt: name, order: 0 }]
}

// Slug único: respeta el que ya existe si es válido, si no lo arma desde el nombre
const resolveSlug = async (
  product: LegacyProduct,
  name: string,
  claimedSlugs: Set<string>
): Promise<string> => {
  const current = typeof product.slug === "string" ? product.slug.trim().toLowerCase() : ""

  if (current && SLUG_REGEX.test(current) && !claimedSlugs.has(current)) {
    claimedSlugs.add(current)
    return current
  }

  const slug = await generateUniqueSlug(name, async (candidate) => claimedSlugs.has(candidate))

  claimedSlugs.add(slug)

  return slug
}

// SKU: si no tiene se genera uno provisorio y determinístico a partir del _id
const resolveSku = (product: LegacyProduct, usedSkus: Set<string>): string => {
  const current = typeof product.sku === "string" ? product.sku.trim() : ""

  if (current && !usedSkus.has(current)) {
    usedSkus.add(current)
    return current
  }

  const base = `CV-${String(product._id).slice(-6).toUpperCase()}`

  let candidate = base
  let suffix = 2

  while (usedSkus.has(candidate)) {
    candidate = `${base}-${suffix}`
    suffix += 1
  }

  usedSkus.add(candidate)

  return candidate
}

const resolveTags = (product: LegacyProduct): string[] => {
  if (!Array.isArray(product.tags)) return []

  return [
    ...new Set(
      product.tags
        .filter((tag): tag is string => typeof tag === "string")
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean)
    )
  ]
}

// Campos que se comparan para saber si el producto realmente cambia
const COMPARED_FIELDS = [
  "slug",
  "sku",
  "category",
  "images",
  "tags",
  "featured",
  "active",
  "discountPrice",
  "discountPercent",
  "deletedAt"
] as const

const snapshot = (doc: Record<string, unknown>): string => {
  const picked: Record<string, string | null> = {}

  for (const field of COMPARED_FIELDS) {
    const value = doc[field]

    if (value === undefined || value === null) {
      picked[field] = null
    } else if (typeof value === "object") {
      picked[field] = JSON.stringify(value)
    } else {
      picked[field] = String(value)
    }
  }

  return JSON.stringify(picked)
}

const migrateCategories = async (products: LegacyProduct[]): Promise<Map<string, Types.ObjectId>> => {
  const variantsByKey = new Map<string, string[]>()

  for (const product of products) {
    // Si ya es un ObjectId la categoría ya fue migrada
    if (typeof product.category !== "string") continue

    const raw = product.category.trim()

    if (!raw) continue

    const key = categoryKey(raw)

    if (!key) continue

    variantsByKey.set(key, [...(variantsByKey.get(key) ?? []), raw])
  }

  const idsByKey = new Map<string, Types.ObjectId>()
  const keys = [...variantsByKey.keys()].sort()

  console.log(`\n📂 Categorías detectadas en los productos: ${keys.length || "(ninguna)"}`)

  for (const [index, key] of keys.entries()) {
    const name = resolveCategoryName(variantsByKey.get(key) ?? [])

    // Se deja lugar entre categorías para que el admin pueda intercalar después
    const id = await findOrCreateCategory(name, (index + 1) * 10)

    idsByKey.set(key, id)

    console.log(`   • "${name}" <- ${[...new Set(variantsByKey.get(key) ?? [])].join(", ")}`)
  }

  // Categoría de resguardo para los productos que no tenían categoría
  const hasOrphans = products.some(
    (product) => product.category === undefined || product.category === null || String(product.category).trim() === ""
  )

  if (hasOrphans) {
    idsByKey.set("", await findOrCreateCategory(FALLBACK_CATEGORY, (keys.length + 1) * 10))
    console.log(`   ⚠️  Hay productos sin categoría: se asigna "${FALLBACK_CATEGORY}"`)
  }

  return idsByKey
}

const resolveCategoryId = async (
  product: LegacyProduct,
  idsByKey: Map<string, Types.ObjectId>
): Promise<Types.ObjectId> => {
  // Ya tiene ObjectId: se valida que la categoría exista
  if (product.category instanceof Types.ObjectId) {
    const exists = await Category.exists({ _id: product.category })

    if (exists) return product.category
  }

  if (typeof product.category === "string" && product.category.trim() !== "") {
    const key = categoryKey(product.category)
    const id = idsByKey.get(key)

    if (id) return id
  }

  const fallback = idsByKey.get("")

  if (!fallback) {
    throw new Error(`No se pudo resolver la categoría de "${product.name ?? String(product._id)}"`)
  }

  return fallback
}

const migrateProducts = async (
  products: LegacyProduct[],
  idsByKey: Map<string, Types.ObjectId>
): Promise<void> => {
  console.log(`\n📦 Productos a revisar: ${products.length}`)

  const claimedSlugs = new Set<string>()
  const usedSkus = new Set<string>()

  let updated = 0
  let unchanged = 0

  for (const product of products) {
    const name = (typeof product.name === "string" ? product.name.trim() : "") || "Producto sin nombre"

    const price = toNumber(product.price)

    const rawDiscount =
      product.discountPrice === null || product.discountPrice === undefined
        ? null
        : toNumber(product.discountPrice)

    // El precio de oferta solo vale si es menor al precio de lista
    const discountPrice = rawDiscount !== null && rawDiscount > 0 && rawDiscount < price ? rawDiscount : null

    const updates: Record<string, unknown> = {
      slug: await resolveSlug(product, name, claimedSlugs),
      sku: resolveSku(product, usedSkus),
      category: await resolveCategoryId(product, idsByKey),
      description:
        (typeof product.description === "string" && product.description.trim()) || "No tiene descripción",
      stock: Math.trunc(toNumber(product.stock)),
      price,
      discountPrice,
      discountPercent: computeDiscountPercent(price, discountPrice),
      images: resolveImages(product, name),
      tags: resolveTags(product),
      featured: product.featured === true,
      active: product.active !== false,
      deletedAt: product.deletedAt ?? null,
      createdAt: product.createdAt ?? new Date(),
      updatedAt: new Date()
    }

    if (snapshot(product as unknown as Record<string, unknown>) === snapshot(updates)) {
      unchanged += 1
      continue
    }

    updated += 1

    if (DRY_RUN) {
      console.log(
        `   [dry-run] se actualizaría "${name}" (slug: ${String(updates.slug)}, sku: ${String(updates.sku)})`
      )
      continue
    }

    await Product.collection.updateOne({ _id: product._id }, { $set: updates })
  }

  console.log(`   ✅ Productos actualizados: ${updated}`)
  console.log(`   ℹ️  Productos sin cambios: ${unchanged}`)
}

const ensureIndexes = async (): Promise<void> => {
  if (DRY_RUN) {
    console.log("\n⏭️  dry-run: no se tocan los índices")
    return
  }

  try {
    await Category.createIndexes()
    await Product.createIndexes()
    console.log("\n✅ Índices verificados (text de búsqueda, slug y sku únicos parciales incluidos)")
  } catch (error) {
    console.warn("\n⚠️  No se pudieron crear todos los índices:", (error as Error).message)
  }
}

const run = async (): Promise<void> => {
  console.log(`🚀 Migración del catálogo${DRY_RUN ? " (dry-run, no escribe)" : ""}`)

  await mongoose.connect(env.URI_DB)

  try {
    const products = (await Product.collection.find({}).toArray()) as unknown as LegacyProduct[]

    const idsByKey = await migrateCategories(products)

    await migrateProducts(products, idsByKey)
    await ensureIndexes()

    const totalCategories = await Category.countDocuments()

    console.log(`\n🎉 Migración finalizada. Categorías en la base: ${totalCategories}`)
  } finally {
    await mongoose.disconnect()
  }
}

run().catch(async (error) => {
  console.error("❌ Error en la migración:", error)
  await mongoose.disconnect().catch(() => undefined)
  process.exit(1)
})

