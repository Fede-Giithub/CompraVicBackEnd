import { OrderStatus } from "../interfaces/Iorder"

export interface SanitizedOrderItem {
  productId: string
  name: string
  price: number
  quantity: number
  subtotal: number
}

export interface SanitizedOrder {
  id: string
  user: string
  products: SanitizedOrderItem[]
  subtotal: number
  discount: number
  total: number
  couponCode: string | null
  status: OrderStatus
  createdAt: Date | null
}

// Igual que el resto de los sanitizadores: `id` (string) en lugar del _id de Mongo,
// y la referencia al producto como productId (el frontend no maneja ObjectId)
export const sanitizeOrder = (order: {
  _id: unknown
  user: unknown
  products?: Array<{
    product?: unknown
    name?: string | null
    price?: number | null
    quantity?: number | null
    subtotal?: number | null
  }>
  subtotal?: number | null
  discount?: number | null
  total?: number | null
  couponCode?: string | null
  status?: OrderStatus
  createdAt?: Date | null
}): SanitizedOrder => ({
  id: String(order._id),
  user: String(order.user),
  products: (order.products ?? []).map((item) => ({
    productId: String(item.product),
    name: item.name ?? "",
    price: item.price ?? 0,
    quantity: item.quantity ?? 0,
    subtotal: item.subtotal ?? 0
  })),
  subtotal: order.subtotal ?? 0,
  discount: order.discount ?? 0,
  total: order.total ?? 0,
  couponCode: order.couponCode ?? null,
  status: order.status ?? "pending",
  createdAt: order.createdAt ?? null
})
