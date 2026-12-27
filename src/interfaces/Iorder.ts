import { Types } from "mongoose"

// Estados por los que pasa un pedido. Todo pedido nace "pending": el cambio de
// estado desde el panel llega en una etapa posterior. "preparing" es el paso
// entre el pago y el despacho.
export type OrderStatus = "pending" | "paid" | "preparing" | "shipped" | "delivered" | "cancelled"

// Línea del pedido: copia del producto al momento de la compra (precio y nombre
// quedan congelados aunque después el producto cambie o se elimine)
export interface IOrderProduct {
  product: Types.ObjectId
  name: string
  // Precio unitario cobrado (el de oferta si el producto lo tenía)
  price: number
  quantity: number
  subtotal: number
}

interface Iorder {
  user: Types.ObjectId
  products: IOrderProduct[]
  // Suma de los subtotales de las líneas (precios recalculados en el servidor)
  subtotal: number
  // Descuento aplicado por el cupón (0 si no se usó cupón)
  discount: number
  total: number
  // Código del cupón usado (texto, no referencia: el cupón se puede borrar sin
  // romper el historial de pedidos)
  couponCode?: string | null
  status: OrderStatus
  createdAt?: Date
  updatedAt?: Date
}

export default Iorder
