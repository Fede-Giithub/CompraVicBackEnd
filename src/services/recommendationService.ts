// Recomendaciones del catálogo (Fase 4 / Etapa 4C): productos relacionados y
// "recomendados para vos". Todo se resuelve con consultas a MongoDB: NO se
// gastan tokens del modelo (el LLM queda solo para el copiloto del panel).
//
// - getRelatedProducts: productos de la misma categoría y, si faltan, con tags
//   en común. Nunca devuelve el producto consultado ni productos agotados.
// - getRecommendations: con usuario logueado se arma con las categorías de sus
//   compras previas (sin repetir lo que ya compró); si es invitado, no tiene
//   compras o sus categorías no tienen candidatos, cae a los más vendidos y,
//   si aún faltan, a los destacados y por último al catálogo.

import { FilterQuery, Types } from "mongoose"
import AppError from "../errors/AppError"
import Iproduct, { IPopulatedCategory } from "../interfaces/Iproduct"
import Order from "../model/OrderModel"
import Product from "../model/ProductModel"

// Producto tal como sale en las respuestas: con la categoría populada (igual
// que GET /products y GET /products/:id)
export type RecommendationProduct = Omit<Iproduct, "category"> & {
  _id: Types.ObjectId
  category: IPopulatedCategory | null
}

// Tope de productos relacionados que devuelve GET /products/:id/related
export const RELATED_PRODUCTS_LIMIT = 4

// Tope de recomendaciones que devuelve GET /recommendations
export const RECOMMENDATIONS_LIMIT = 6

// Cuántos pedidos del usuario se miran para armar su perfil de categorías
export const RECOMMENDATIONS_ORDERS_LIMIT = 20

// Categorías distintas que se usan para buscar candidatos (las más compradas)
export const RECOMMENDATIONS_CATEGORIES_LIMIT = 5

// Estados que cuentan como venta real: los mismos que usa el dashboard
export const REVENUE_STATUSES = ["paid", "delivered"] as const

// Estrategia con la que se armó la respuesta: el front la usa para el título
// de la sección ("Porque compraste...", "Los más vendidos", "Destacados"...)
export type RecommendationStrategy = "history" | "best-sellers" | "featured" | "catalog"

export interface RecommendationResult {
  products: RecommendationProduct[]
  strategy: RecommendationStrategy
  // true solo cuando se personalizó con las compras previas del usuario
  personalized: boolean
}

interface UserTaste {
  // Categorías de sus compras, de la más a la menos comprada
  categoryIds: string[]
  // Productos que ya compró: no se vuelven a recomendar
  purchasedIds: Set<string>
}

interface FallbackResult {
  products: RecommendationProduct[]
  strategy: RecommendationStrategy
}

interface BestSellerRow {
  _id: Types.ObjectId
  unitsSold: number
}

// La categoría siempre viaja populada en las respuestas de productos
const PRODUCT_POPULATE = { path: "category", select: "name slug" }

// Orden de los candidatos: primero los destacados, después los mejor puntuados
// y por último los más nuevos. El _id desempata para que el resultado sea estable.
const CANDIDATE_SORT: Record<string, 1 | -1> = {
  featured: -1,
  ratingAverage: -1,
  createdAt: -1,
  _id: 1
}

// Lo único que el público puede ver y comprar: activo, sin soft delete y con stock
const publicFilter = (): FilterQuery<Iproduct> => ({
  deletedAt: null,
  active: true,
  stock: { $gt: 0 }
})

const toObjectIds = (ids: string[]): Types.ObjectId[] => ids.map((id) => new Types.ObjectId(id))

// ---- Productos relacionados (GET /products/:id/related) ----

// Productos que acompañan a uno dado: misma categoría primero y, si no alcanza,
// los que comparten algún tag. El producto consultado nunca aparece y solo se
// devuelven productos activos, sin soft delete y con stock.
export const getRelatedProducts = async (
  productId: string,
  limit = RELATED_PRODUCTS_LIMIT
): Promise<RecommendationProduct[]> => {
  const product = await Product.findOne({ _id: productId, deletedAt: null, active: true })
    .select("category tags")
    .lean()

  if (!product) {
    throw AppError.notFound("Producto no encontrado")
  }

  const baseFilter: FilterQuery<Iproduct> = { ...publicFilter(), _id: { $ne: product._id } }
  const tags = (product.tags ?? []).filter(Boolean)

  const [sameCategory, sameTags] = await Promise.all([
    Product.find({ ...baseFilter, category: product.category })
      .populate(PRODUCT_POPULATE)
      .sort(CANDIDATE_SORT)
      .limit(limit)
      .lean(),
    tags.length > 0
      ? Product.find({ ...baseFilter, tags: { $in: tags } })
          .populate(PRODUCT_POPULATE)
          .sort(CANDIDATE_SORT)
          .limit(limit)
          .lean()
      : Promise.resolve([])
  ])

  // Primero la misma categoría y después los tags coincidentes, sin repetir
  const seen = new Set<string>([String(product._id)])
  const related: RecommendationProduct[] = []

  for (const candidate of [...sameCategory, ...sameTags]) {
    const id = String(candidate._id)

    if (seen.has(id)) continue

    seen.add(id)
    related.push(candidate as unknown as RecommendationProduct)

    if (related.length >= limit) break
  }

  return related
}

// ---- Recomendaciones (GET /recommendations) ----

// Perfil de compras del usuario: categorías de los productos que compró (sin
// contar los pedidos cancelados), de la más a la menos comprada. El pedido
// guarda la foto del ítem (productId, name, price...), no la categoría: la
// categoría actual se lee del producto.
const getUserTaste = async (userId: string): Promise<UserTaste> => {
  const empty: UserTaste = { categoryIds: [], purchasedIds: new Set() }

  if (!Types.ObjectId.isValid(userId)) return empty

  const orders = await Order.find({
    user: new Types.ObjectId(userId),
    status: { $ne: "cancelled" }
  })
    .sort({ createdAt: -1, _id: -1 })
    .limit(RECOMMENDATIONS_ORDERS_LIMIT)
    .select("items")
    .lean()

  const quantityByProduct = new Map<string, number>()

  for (const order of orders) {
    for (const item of order.items ?? []) {
      const id = String(item.productId)

      quantityByProduct.set(id, (quantityByProduct.get(id) ?? 0) + item.quantity)
    }
  }

  if (quantityByProduct.size === 0) return empty

  const products = await Product.find({ _id: { $in: toObjectIds([...quantityByProduct.keys()]) } })
    .select("category")
    .lean()

  const weightByCategory = new Map<string, number>()

  for (const product of products) {
    const quantity = quantityByProduct.get(String(product._id)) ?? 0
    const categoryId = String(product.category)

    weightByCategory.set(categoryId, (weightByCategory.get(categoryId) ?? 0) + quantity)
  }

  const categoryIds = [...weightByCategory.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, RECOMMENDATIONS_CATEGORIES_LIMIT)
    .map(([categoryId]) => categoryId)

  return { categoryIds, purchasedIds: new Set(quantityByProduct.keys()) }
}

// Candidatos de las categorías que compró, sin repetir lo que ya compró.
// Una consulta por categoría (son pocas): así ninguna categoría queda afuera
// porque otra tenga muchos más productos, y el orden final respeta cuál
// compró más.
const getTasteProducts = async (taste: UserTaste, limit: number): Promise<RecommendationProduct[]> => {
  if (taste.categoryIds.length === 0) return []

  const purchasedIds = toObjectIds([...taste.purchasedIds])

  const perCategory = await Promise.all(
    taste.categoryIds.map((categoryId) =>
      Product.find({
        ...publicFilter(),
        category: new Types.ObjectId(categoryId),
        _id: { $nin: purchasedIds }
      })
        .populate(PRODUCT_POPULATE)
        .sort(CANDIDATE_SORT)
        .limit(limit)
        .lean()
    )
  )

  return perCategory.flat().slice(0, limit) as unknown as RecommendationProduct[]
}

// Ranking de los más vendidos: unidades vendidas en pedidos pagados o entregados
// (pending, preparing, shipped y cancelled no suman, igual que en el dashboard)
const getBestSellerIds = async (limit: number): Promise<string[]> => {
  const rows = await Order.aggregate<BestSellerRow>([
    { $match: { status: { $in: REVENUE_STATUSES } } },
    { $unwind: "$items" },
    { $group: { _id: "$items.productId", unitsSold: { $sum: "$items.quantity" } } },
    { $sort: { unitsSold: -1, _id: 1 } },
    { $limit: limit }
  ])

  return rows.map((row) => String(row._id))
}

// Fallback para invitados, usuarios sin compras o usuarios cuyas categorías no
// tienen productos disponibles: más vendidos -> destacados -> lo más nuevo.
const getFallbackProducts = async (limit: number, excludeIds: string[]): Promise<FallbackResult> => {
  if (limit <= 0) {
    return { products: [], strategy: "catalog" }
  }

  const excluded = new Set(excludeIds)
  const picked: RecommendationProduct[] = []

  // 1) Los más vendidos: el ranking trae ids y después se buscan los productos
  //    (alguno puede haberse quedado sin stock o haber sido eliminado)
  const bestSellerIds = await getBestSellerIds(limit + excluded.size)

  if (bestSellerIds.length > 0) {
    const products = await Product.find({
      ...publicFilter(),
      _id: { $in: toObjectIds(bestSellerIds), $nin: toObjectIds([...excluded]) }
    })
      .populate(PRODUCT_POPULATE)
      .lean()

    const byId = new Map(products.map((product) => [String(product._id), product]))

    for (const id of bestSellerIds) {
      if (picked.length >= limit) break
      if (excluded.has(id)) continue

      const product = byId.get(id)

      if (!product) continue

      picked.push(product as unknown as RecommendationProduct)
      excluded.add(id)
    }
  }

  const bestSellerCount = picked.length

  // 2) Destacados para completar
  if (picked.length < limit) {
    const featured = await Product.find({
      ...publicFilter(),
      featured: true,
      _id: { $nin: toObjectIds([...excluded]) }
    })
      .populate(PRODUCT_POPULATE)
      .sort(CANDIDATE_SORT)
      .limit(limit - picked.length)
      .lean()

    for (const product of featured) {
      picked.push(product as unknown as RecommendationProduct)
      excluded.add(String(product._id))
    }
  }

  const featuredCount = picked.length - bestSellerCount

  // 3) Último recurso: lo más nuevo del catálogo (base chica o todo agotado)
  if (picked.length < limit) {
    const newest = await Product.find({
      ...publicFilter(),
      _id: { $nin: toObjectIds([...excluded]) }
    })
      .populate(PRODUCT_POPULATE)
      .sort({ createdAt: -1, _id: 1 })
      .limit(limit - picked.length)
      .lean()

    for (const product of newest) {
      picked.push(product as unknown as RecommendationProduct)
      excluded.add(String(product._id))
    }
  }

  let strategy: RecommendationStrategy = "catalog"

  if (bestSellerCount > 0) {
    strategy = "best-sellers"
  } else if (featuredCount > 0) {
    strategy = "featured"
  }

  return { products: picked, strategy }
}

// Recomendaciones para la home: con usuario logueado se personalizan con sus
// compras; si no alcanza (o es invitado), se completan con el fallback.
export const getRecommendations = async (userId?: string | null): Promise<RecommendationResult> => {
  const excludeIds = new Set<string>()

  if (userId) {
    const taste = await getUserTaste(userId)

    for (const id of taste.purchasedIds) excludeIds.add(id)

    const historyProducts = await getTasteProducts(taste, RECOMMENDATIONS_LIMIT)

    if (historyProducts.length > 0) {
      for (const product of historyProducts) excludeIds.add(String(product._id))

      const remaining = RECOMMENDATIONS_LIMIT - historyProducts.length
      const fallback =
        remaining > 0 ? await getFallbackProducts(remaining, [...excludeIds]) : { products: [] }

      return {
        products: [...historyProducts, ...fallback.products],
        strategy: "history",
        personalized: true
      }
    }
  }

  const fallback = await getFallbackProducts(RECOMMENDATIONS_LIMIT, [...excludeIds])

  return {
    products: fallback.products,
    strategy: fallback.strategy,
    personalized: false
  }
}
