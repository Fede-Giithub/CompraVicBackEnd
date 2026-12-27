import { model, Model, Schema } from "mongoose"
import IpaymentEvent, { PAYMENT_EVENT_OUTCOMES } from "../interfaces/IpaymentEvent"

// Notificaciones de pago procesadas (Fase 2 / Paso 2C: Mercado Pago Checkout Pro).
// Sirve para dos cosas: dejar registro de lo que informó Mercado Pago y evitar
// que un mismo pago se aplique dos veces sobre la orden.
const PaymentEventSchema = new Schema<IpaymentEvent>(
  {
    paymentId: { type: String, required: true, trim: true, maxlength: 120 },
    orderId: { type: Schema.Types.ObjectId, ref: "Order", default: null },
    status: { type: String, required: true, trim: true, maxlength: 40 },
    statusDetail: { type: String, trim: true, maxlength: 120, default: null },
    externalReference: { type: String, trim: true, maxlength: 160, default: null },
    amount: { type: Number, default: null },
    outcome: {
      type: String,
      enum: PAYMENT_EVENT_OUTCOMES,
      required: true,
      default: "processing"
    },
    processedAt: { type: Date, default: Date.now }
  },
  {
    timestamps: true,
    versionKey: false
  }
)

// Un pago por estado: el índice único es el que frena las notificaciones
// repetidas o simultáneas que manda Mercado Pago
PaymentEventSchema.index({ paymentId: 1 }, { unique: true })
// Pagos de una orden (soporte / conciliación desde el panel)
PaymentEventSchema.index({ orderId: 1, createdAt: -1 })

const PaymentEvent: Model<IpaymentEvent> = model("PaymentEvent", PaymentEventSchema)

export default PaymentEvent
