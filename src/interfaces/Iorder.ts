import { Types } from "mongoose"

// Estados del pedido (Fase 2 / Paso 2B). Se exportan como constantes para que el
// modelo (enum) y el validador de Zod usen exactamente la misma lista.
export const ORDER_STATUSES = [
  "pending",
  "paid",
  "preparing",
  "shipped",
  "delivered",
  "cancelled"
] as const

export type OrderStatus = (typeof ORDER_STATUSES)[number]

// Métodos de pago aceptados. Con "mercadopago" el pago se genera en
// POST /payments/preference (Checkout Pro, Fase 2 / Paso 2C) y el webhook de
// Mercado Pago es el que marca la orden como "paid" y completa el paymentId.
export const PAYMENT_METHODS = ["mercadopago", "transfer"] as const

export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

// Datos del comprador: se guardan siempre, incluso en compras de invitado (sin user)
export interface IOrderBuyer {
  name: string
  email: string
  phone: string
}

export interface IOrderShippingAddress {
  street: string
  number: string
  apartment?: string | null
  postalCode: string
  city: string
  province: string
}

// Ítem de la orden: es una foto inmutable del producto al momento de la compra,
// así el historial no cambia si después cambian el precio, el nombre o la imagen
export interface IOrderItem {
  productId: Types.ObjectId
  name: string
  price: number
  quantity: number
  image?: string | null
}

// Cada cambio de estado queda registrado en el historial de la orden
export interface IOrderHistoryEntry {
  status: OrderStatus
  date: Date
  note?: string
}

interface Iorder {
  // Número legible y único: ORD-2026-0001
  orderNumber: string
  // Usuario logueado que hizo la compra (null en compras de invitado)
  user?: Types.ObjectId | null
  buyer: IOrderBuyer
  shippingAddress: IOrderShippingAddress
  items: IOrderItem[]
  subtotal: number
  // Descuento del cupón aplicado en el checkout (0 si el pedido no tuvo cupón)
  discount: number
  shippingCost: number
  // Total cobrado: subtotal - discount + shippingCost
  total: number
  status: OrderStatus
  paymentMethod: PaymentMethod
  // Id de la operación en la pasarela de pago (opcional)
  paymentId?: string | null
  // Código del cupón usado, guardado como texto: si el cupón se borra del panel
  // el historial del pedido sigue mostrando qué cupón se aplicó (Fase 3 / Etapa 3B)
  couponCode?: string | null
  history: IOrderHistoryEntry[]
  createdAt?: Date
  updatedAt?: Date
}

export default Iorder
