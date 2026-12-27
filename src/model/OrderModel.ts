import { model, Model, Schema } from "mongoose"
import Iorder, { IOrderProduct, OrderStatus } from "../interfaces/Iorder"

export const ORDER_STATUSES: OrderStatus[] = [
  "pending",
  "paid",
  "preparing",
  "shipped",
  "delivered",
  "cancelled"
]

// Cada línea guarda su propio subtotal: es la foto del producto al comprar
const OrderProductSchema = new Schema<IOrderProduct>(
  {
    product: { type: Schema.Types.ObjectId, ref: "Product", required: true },
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    subtotal: { type: Number, required: true, min: 0 }
  },
  { _id: false }
)

const OrderSchema = new Schema<Iorder>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    products: {
      type: [OrderProductSchema],
      required: true,
      validate: {
        validator: (items: IOrderProduct[]) => Array.isArray(items) && items.length > 0,
        message: "El pedido debe tener al menos un producto"
      }
    },
    subtotal: { type: Number, required: true, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    total: { type: Number, required: true, min: 0 },
    // uppercase: el código del cupón se guarda igual que en Coupon (siempre mayúsculas)
    couponCode: { type: String, default: null, trim: true, uppercase: true },
    status: { type: String, enum: ORDER_STATUSES, default: "pending" }
  },
  {
    timestamps: true,
    versionKey: false
  }
)

// "Mis pedidos" (más nuevos primero) y el listado por estado del panel
OrderSchema.index({ user: 1, createdAt: -1 })
OrderSchema.index({ status: 1, createdAt: -1 })
// Para saber qué pedidos usaron un cupón
OrderSchema.index({ couponCode: 1 })

const Order: Model<Iorder> = model("Order", OrderSchema)

export default Order
