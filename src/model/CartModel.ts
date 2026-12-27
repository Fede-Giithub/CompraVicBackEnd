import { model, Model, Schema } from "mongoose"
import Icart, { ICartItem } from "../interfaces/Icart"

// Cada ítem apunta al producto (no guarda una copia del catálogo) y recuerda el
// precio que tenía al agregarse para poder advertir si cambió
const CartItemSchema = new Schema<ICartItem>(
  {
    product: { type: Schema.Types.ObjectId, ref: "Product", required: true },
    quantity: { type: Number, required: true, min: 1 },
    priceSnapshot: { type: Number, required: true, min: 0 }
  },
  { _id: false }
)

const CartSchema = new Schema<Icart>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", default: null },
    sessionId: { type: String, trim: true, default: null },
    items: { type: [CartItemSchema], default: [] }
  },
  {
    timestamps: true,
    versionKey: false
  }
)

// Un carrito por usuario y uno por sesión de invitado. Los índices son parciales
// para que los documentos con user/sessionId en null no choquen entre sí (mismo
// criterio que los índices de slug/sku en Product)
CartSchema.index({ user: 1 }, { unique: true, partialFilterExpression: { user: { $type: "objectId" } } })
CartSchema.index({ sessionId: 1 }, { unique: true, partialFilterExpression: { sessionId: { $type: "string" } } })

// El carrito pertenece a un usuario O a una sesión de invitado, nunca a los dos
CartSchema.pre("validate", function (next) {
  const hasUser = Boolean(this.user)
  const hasSession = Boolean(this.sessionId)

  if (hasUser === hasSession) {
    const message = "El carrito debe tener un usuario o un sessionId (no ambos)"
    this.invalidate("user", message)
    this.invalidate("sessionId", message)
  }

  next()
})

const Cart: Model<Icart> = model("Cart", CartSchema)

export default Cart
