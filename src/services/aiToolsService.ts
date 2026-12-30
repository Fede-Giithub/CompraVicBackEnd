// Herramientas (function calling) del asistente virtual (Fase 4 / Etapa 4B)
//
// El modelo ya no recibe el catálogo completo dentro del system prompt: en su
// lugar tiene herramientas que consultan MongoDB y devuelven solo lo que
// necesita para responder el turno. Así el prompt no crece con el catálogo y el
// asistente recomienda productos reales, con el precio y el stock del momento.
//
// - searchProducts: hasta 6 productos activos que coincidan con la búsqueda
// - getProductDetail: descripción, stock y precio de un producto puntual
// - getMyOrders / getMyCart: solo si la request viene con usuario autenticado
//
// Cada producto que devuelven searchProducts y getProductDetail se avisa por
// `onProductsReferenced`: el controller los junta en `referencedProducts` para
// que el front dibuje las tarjetas de producto debajo de la respuesta.

import { tool } from "ai"
import { FilterQuery, Types } from "mongoose"
import { z } from "zod"
import Iproduct, { IPopulatedCategory } from "../interfaces/Iproduct"
import { OrderStatus, PaymentMethod } from "../interfaces/Iorder"
import Category from "../model/CategoryModel"
import Order from "../model/OrderModel"
import Product from "../model/ProductModel"
import { escapeRegex } from "../utils/escapeRegex"
import { computeDiscountPercent, roundCurrency } from "../utils/pricing"
import { buildCartPayload, findCart } from "./cartService"

// Tope de productos que devuelve searchProducts: alcanza para recomendar sin
// inflar el contexto del modelo
export const TOOL_SEARCH_PRODUCTS_LIMIT = 6

// Tope de pedidos que devuelve getMyOrders (del más nuevo al más viejo)
export const TOOL_MY_ORDERS_LIMIT = 5

// Tope de palabras de la búsqueda: evita armar un $and gigante con lo que escriba
// el usuario
const SEARCH_TOKENS_LIMIT = 6

const OBJECT_ID_REGEX = /^[a-f\d]{24}$/i

// Precio final de venta evaluado por Mongo: el de oferta (discountPrice) si
// existe y es menor al de lista; si no, el de lista. Mismo criterio que
// computeFinalPrice, pero para filtrar por precio máximo en la consulta.
const FINAL_PRICE_EXPRESSION = {
  $let: {
    vars: { offer: { $ifNull: ["$discountPrice", null] } },
    in: {
      $cond: [
        { $and: [{ $ne: ["$$offer", null] }, { $lt: ["$$offer", "$price"] }] },
        "$$offer",
        "$price"
      ]
    }
  }
}

export interface AiCategoryReference {
  id: string
  name: string
  slug: string
}

// Producto tal como viaja al modelo y en referencedProducts
export interface AiProductReference {
  id: string
  name: string
  slug: string
  price: number
  discountPrice: number | null
  stock: number
  category: AiCategoryReference | null
}

// Detalle de un producto puntual: lo que devuelve getProductDetail
export interface AiProductDetail extends AiProductReference {
  description: string
  discountPercent: number
  tags: string[]
  ratingAverage: number
  ratingCount: number
}

export interface AiOrderSummary {
  orderNumber: string
  status: OrderStatus
  total: number
  paymentMethod: PaymentMethod
  createdAt: Date | null
  items: Array<{ name: string; quantity: number; unitPrice: number }>
  // Fecha del último cambio de estado (o del alta del pedido si todavía no tuvo)
  lastUpdate: Date | null
}

export interface AiCartSummary {
  items: Array<{
    productId: string
    name: string | null
    quantity: number
    unitPrice: number
    lineTotal: number
    availableStock: number
    priceChanged: boolean
  }>
  unavailableItems: Array<{ productId: string; name: string | null; quantity: number }>
  subtotal: number
  totalQuantity: number
  warnings: string[]
}

// Producto tal como sale de Mongo (lean + categoría populada)
interface AssistantProductDoc {
  _id: Types.ObjectId
  name: string
  slug: string
  description?: string
  price: number
  discountPrice?: number | null
  discountPercent?: number
  stock: number
  tags?: string[]
  category?: Types.ObjectId | IPopulatedCategory | null
  ratingAverage?: number
  ratingCount?: number
}

export interface SearchProductsInput {
  query?: string
  category?: string
  maxPrice?: number
  inStockOnly?: boolean
}

const toCategoryReference = (
  category: AssistantProductDoc["category"]
): AiCategoryReference | null => {
  // Sin populate la categoría es solo el ObjectId: no sirve para mostrar
  if (!category || category instanceof Types.ObjectId) return null

  return { id: String(category._id), name: category.name, slug: category.slug }
}

const toProductReference = (product: AssistantProductDoc): AiProductReference => ({
  id: String(product._id),
  name: product.name,
  slug: product.slug,
  price: product.price,
  discountPrice: product.discountPrice ?? null,
  stock: product.stock,
  category: toCategoryReference(product.category)
})

const toProductDetail = (product: AssistantProductDoc): AiProductDetail => ({
  ...toProductReference(product),
  description: product.description ?? "",
  discountPercent:
    product.discountPercent ?? computeDiscountPercent(product.price, product.discountPrice),
  tags: product.tags ?? [],
  ratingAverage: product.ratingAverage ?? 0,
  ratingCount: product.ratingCount ?? 0
})

// Solo los campos de AiProductReference: referencedProducts tiene siempre la
// misma forma aunque el producto venga del detalle
const pickProductReference = (product: AiProductReference): AiProductReference => ({
  id: product.id,
  name: product.name,
  slug: product.slug,
  price: product.price,
  discountPrice: product.discountPrice,
  stock: product.stock,
  category: product.category
})

// Busca la categoría por id, slug o nombre. Primero exacto y, si no aparece,
// por coincidencia parcial ("notebooks" -> "Notebooks"), porque el nombre de la
// categoría lo adivina el modelo: no tiene el listado completo.
const findCategoryIdByRef = async (value: string): Promise<Types.ObjectId | null> => {
  const trimmed = value.trim()

  if (!trimmed) return null

  const exactOr: Record<string, unknown>[] = [
    { slug: trimmed.toLowerCase() },
    { name: new RegExp(`^${escapeRegex(trimmed)}$`, "i") }
  ]

  if (OBJECT_ID_REGEX.test(trimmed)) exactOr.push({ _id: trimmed })

  const exact = await Category.findOne({ $or: exactOr }).select("_id").lean()

  if (exact) return exact._id

  const partial = new RegExp(escapeRegex(trimmed), "i")
  const contains = await Category.findOne({ $or: [{ slug: partial }, { name: partial }] })
    .select("_id")
    .lean()

  return contains?._id ?? null
}

// Busca hasta TOOL_SEARCH_PRODUCTS_LIMIT productos que se pueden comprar
// (activos y sin soft delete), con la categoría populada
export const searchProductsForAssistant = async (
  input: SearchProductsInput
): Promise<AiProductReference[]> => {
  const filter: FilterQuery<Iproduct> = { deletedAt: null, active: true }

  // Por defecto solo productos con stock: el asistente recomienda lo que se puede comprar
  if (input.inStockOnly !== false) {
    filter.stock = { $gt: 0 }
  }

  if (input.category?.trim()) {
    const categoryId = await findCategoryIdByRef(input.category)

    // Categoría inexistente: lista vacía (mismo criterio que GET /products)
    if (!categoryId) return []

    filter.category = categoryId
  }

  // Cada palabra tiene que aparecer en el nombre, los tags o la descripción
  const tokens = (input.query ?? "")
    .trim()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean)
    .slice(0, SEARCH_TOKENS_LIMIT)

  if (tokens.length > 0) {
    filter.$and = tokens.map((token) => {
      // escapeRegex evita inyección de regex y ReDoS con lo que escribe el usuario
      const pattern = new RegExp(escapeRegex(token), "i")

      return { $or: [{ name: pattern }, { tags: pattern }, { description: pattern }] }
    })
  }

  if (input.maxPrice !== undefined) {
    filter.$expr = { $lte: [FINAL_PRICE_EXPRESSION, input.maxPrice] }
  }

  const products = (await Product.find(filter)
    .select("name slug price discountPrice stock category")
    .populate({ path: "category", select: "name slug" })
    .sort({ featured: -1, name: 1, _id: 1 })
    .limit(TOOL_SEARCH_PRODUCTS_LIMIT)
    .lean()) as unknown as AssistantProductDoc[]

  return products.map(toProductReference)
}

// Detalle de un producto puntual por id o slug. Null si no existe o si no está
// a la venta (inactivo o con soft delete).
export const getProductDetailForAssistant = async (
  productIdOrSlug: string
): Promise<AiProductDetail | null> => {
  const ref = productIdOrSlug.trim()

  if (!ref) return null

  const filter: FilterQuery<Iproduct> = { deletedAt: null, active: true }

  if (OBJECT_ID_REGEX.test(ref)) {
    filter._id = ref
  } else {
    filter.slug = ref.toLowerCase()
  }

  const product = (await Product.findOne(filter)
    .select(
      "name slug description price discountPrice discountPercent stock category tags ratingAverage ratingCount"
    )
    .populate({ path: "category", select: "name slug" })
    .lean()) as unknown as AssistantProductDoc | null

  return product ? toProductDetail(product) : null
}

// Últimos pedidos del usuario logueado, del más nuevo al más viejo
export const getMyOrdersForAssistant = async (userId: string): Promise<AiOrderSummary[]> => {
  if (!OBJECT_ID_REGEX.test(userId)) return []

  const orders = await Order.find({ user: new Types.ObjectId(userId) })
    .sort({ createdAt: -1, _id: -1 })
    .limit(TOOL_MY_ORDERS_LIMIT)
    .select("orderNumber status total paymentMethod items history createdAt")
    .lean()

  return orders.map((order) => {
    const history = order.history ?? []
    const lastEntry = history[history.length - 1]

    return {
      orderNumber: order.orderNumber,
      status: order.status,
      total: roundCurrency(order.total),
      paymentMethod: order.paymentMethod,
      createdAt: order.createdAt ?? null,
      items: (order.items ?? []).map((item) => ({
        name: item.name,
        quantity: item.quantity,
        unitPrice: item.price
      })),
      lastUpdate: lastEntry?.date ?? order.createdAt ?? null
    }
  })
}

// Carrito actual del usuario logueado: mismo cálculo que GET /cart (precios
// actuales, subtotal y advertencias), pero resumido para que lo lea el modelo
export const getMyCartForAssistant = async (userId: string): Promise<AiCartSummary> => {
  const empty: AiCartSummary = {
    items: [],
    unavailableItems: [],
    subtotal: 0,
    totalQuantity: 0,
    warnings: []
  }

  if (!OBJECT_ID_REGEX.test(userId)) return empty

  const cart = await findCart({ user: new Types.ObjectId(userId) })

  // Sin carrito guardado el usuario todavía no agregó nada
  if (!cart) return empty

  const payload = await buildCartPayload(cart._id)

  return {
    items: payload.items.map((item) => ({
      productId: item.productId,
      name: item.product?.name ?? null,
      quantity: item.quantity,
      unitPrice: item.currentPrice,
      lineTotal: roundCurrency(item.lineTotal),
      availableStock: item.availableStock,
      priceChanged: item.priceChanged
    })),
    unavailableItems: payload.unavailableItems.map((item) => ({
      productId: item.productId,
      name: item.product?.name ?? null,
      quantity: item.quantity
    })),
    subtotal: payload.subtotal,
    totalQuantity: payload.totalQuantity,
    warnings: payload.warnings.map((warning) => warning.message)
  }
}

export interface AssistantToolsOptions {
  // Usuario autenticado de la request: habilita getMyOrders y getMyCart
  userId?: string | null
  // Se llama con cada producto que devuelven las herramientas de productos
  onProductsReferenced?: (products: AiProductReference[]) => void
}

// Arma el set de herramientas para generateText. Las de pedidos y carrito solo
// existen si hay usuario autenticado: un invitado no tiene cuenta que consultar.
export const createAssistantTools = ({ userId, onProductsReferenced }: AssistantToolsOptions) => {
  const collect = (products: AiProductReference[]): void => {
    if (products.length === 0) return

    onProductsReferenced?.(products.map(pickProductReference))
  }

  const productTools = {
    searchProducts: tool({
      description:
        "Busca hasta 6 productos del catálogo de CompraVic. Usala siempre que el usuario pida productos, pregunte por precios o stock o pida recomendaciones. Devuelve id, nombre, slug, precio, precio de oferta (discountPrice), stock y categoría.",
      inputSchema: z.object({
        query: z
          .string()
          .optional()
          .describe("Texto a buscar en el nombre, los tags y la descripción (ej: 'notebook gamer')"),
        category: z.string().optional().describe("Slug o nombre de la categoría (ej: 'notebooks')"),
        maxPrice: z.number().nonnegative().optional().describe("Precio máximo en pesos"),
        inStockOnly: z
          .boolean()
          .optional()
          .describe("Si es true (por defecto) solo devuelve productos con stock")
      }),
      execute: async (input) => {
        const products = await searchProductsForAssistant(input)

        collect(products)

        return { total: products.length, products }
      }
    }),
    getProductDetail: tool({
      description:
        "Devuelve la descripción completa, el stock y el precio de un producto puntual del catálogo. Usala cuando el usuario pregunte por un producto específico o por más detalle del que dio searchProducts.",
      inputSchema: z.object({
        productIdOrSlug: z.string().describe("Id o slug del producto (ej: 'notebook-gamer-pro')")
      }),
      execute: async ({ productIdOrSlug }) => {
        const product = await getProductDetailForAssistant(productIdOrSlug)

        if (product) collect([product])

        return { product }
      }
    })
  }

  if (!userId) return productTools

  return {
    ...productTools,
    getMyOrders: tool({
      description:
        "Devuelve los últimos pedidos del usuario autenticado: número, estado, total, productos y fecha del último cambio de estado. Usala cuando pregunte por sus pedidos o por el estado de un envío.",
      inputSchema: z.object({}),
      execute: async () => {
        const orders = await getMyOrdersForAssistant(userId)

        return { total: orders.length, orders }
      }
    }),
    getMyCart: tool({
      description:
        "Devuelve el carrito actual del usuario autenticado: productos, cantidades, precios actuales, subtotal y advertencias (stock o cambios de precio).",
      inputSchema: z.object({}),
      execute: async () => {
        const cart = await getMyCartForAssistant(userId)

        return cart
      }
    })
  }
}
