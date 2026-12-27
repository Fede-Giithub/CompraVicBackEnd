import { model, Model, Schema } from "mongoose"
import Iorder, {
  IOrderBuyer,
  IOrderHistoryEntry,
  IOrderItem,
  IOrderShippingAddress,
  ORDER_STATUSES,
  PAYMENT_METHODS
} from "../interfaces/Iorder"

// Datos del comprador (obligatorios también en compras de invitado)
const OrderBuyerSchema = new Schema<IOrderBuyer>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 120 },
    phone: { type: String, required: true, trim: true, maxlength: 40 }
  },
  { _id: false }
)

const OrderShippingAddressSchema = new Schema<IOrderShippingAddress>(
  {
    street: { type: String, required: true, trim: true, maxlength: 160 },
    number: { type: String, required: true, trim: true, maxlength: 20 },
    apartment: { type: String, trim: true, maxlength: 40, default: null },
    postalCode: { type: String, required: true, trim: true, maxlength: 20 },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    province: { type: String, required: true, trim: true, maxlength: 80 }
  },
  { _id: false }
)

// Snapshot inmutable: guarda el nombre, precio e imagen que tenía el producto al
// momento de la compra (el productId queda como referencia para el reintegro de stock)
const OrderItemSchema = new Schema<IOrderItem>(
  {
    productId: { type: Schema.Types.ObjectId, ref: "Product", required: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    price: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    image: { type: String, trim: true, maxlength: 300, default: null }
  },
  { _id: false }
)

const OrderHistoryEntrySchema = new Schema<IOrderHistoryEntry>(
  {
    status: { type: String, enum: ORDER_STATUSES, required: true },
    date: { type: Date, required: true, default: Date.now },
    note: { type: String, trim: true, maxlength: 300, default: "" }
  },
  { _id: false }
)

const OrderSchema = new Schema<Iorder>(
  {
    orderNumber: { type: String, required: true, trim: true, uppercase: true },
    // En compras de invitado queda en null (el comprador se identifica por buyer)
    user: { type: Schema.Types.ObjectId, ref: "User", default: null },
    buyer: { type: OrderBuyerSchema, required: true },
    shippingAddress: { type: OrderShippingAddressSchema, required: true },
    items: {
      type: [OrderItemSchema],
      required: true,
      validate: {
        validator: (items: IOrderItem[]) => items.length > 0,
        message: "La orden debe tener al menos un producto"
      }
    },
    subtotal: { type: Number, required: true, min: 0 },
    // Descuento del cupón (Fase 3 / Etapa 3B): 0 cuando el pedido no tiene cupón
    discount: { type: Number, required: true, min: 0, default: 0 },
    shippingCost: { type: Number, required: true, min: 0, default: 0 },
    total: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ORDER_STATUSES, default: "pending" },
    paymentMethod: { type: String, enum: PAYMENT_METHODS, required: true },
    paymentId: { type: String, trim: true, maxlength: 120, default: null },
    // Código del cupón usado (texto, no referencia: el cupón se puede borrar)
    couponCode: { type: String, trim: true, uppercase: true, maxlength: 40, default: null },
    history: { type: [OrderHistoryEntrySchema], default: [] }
  },
  {
    timestamps: true,
    versionKey: false
  }
)

// Número de orden único (lo genera orderService con un contador atómico)
OrderSchema.index({ orderNumber: 1 }, { unique: true })
// Órdenes de un usuario y listado del panel: siempre ordenados por fecha
OrderSchema.index({ user: 1, createdAt: -1 })
OrderSchema.index({ status: 1, createdAt: -1 })
OrderSchema.index({ createdAt: -1 })
// Pedidos hechos con un cupón puntual (historial de uso del cupón)
OrderSchema.index({ couponCode: 1 })

const Order: Model<Iorder> = model("Order", OrderSchema)

export default Order
