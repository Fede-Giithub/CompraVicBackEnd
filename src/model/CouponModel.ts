import { model, Model, Schema } from "mongoose"
import Icoupon from "../interfaces/Icoupon"

const CouponSchema = new Schema<Icoupon>(
  {
    // uppercase: true además de la normalización en el validador: el código se
    // guarda siempre en mayúsculas y no se crean duplicados por mayúsculas/minúsculas
    code: { type: String, required: true, trim: true, uppercase: true, maxlength: 40 },
    type: { type: String, enum: ["percent", "fixed"], required: true },
    value: { type: Number, required: true, min: 0 },
    minPurchase: { type: Number, default: 0, min: 0 },
    // null = sin tope de usos
    maxUses: { type: Number, default: null, min: 1 },
    usedCount: { type: Number, default: 0, min: 0 },
    validFrom: { type: Date, required: true },
    validTo: { type: Date, required: true },
    active: { type: Boolean, default: true }
  },
  {
    timestamps: true,
    versionKey: false
  }
)

// Un solo cupón por código
CouponSchema.index({ code: 1 }, { unique: true })
// Apoyo al listado del panel y a la validación de vigencia
CouponSchema.index({ active: 1, validTo: 1 })

// Segunda barrera de validación (la primera es Zod en el controller)
CouponSchema.pre("validate", function (next) {
  if (this.type === "percent" && this.value > 100) {
    this.invalidate("value", "Un cupón porcentual no puede superar el 100%")
    return next()
  }

  if (this.validFrom && this.validTo && this.validTo <= this.validFrom) {
    this.invalidate("validTo", "La fecha de fin debe ser posterior a la de inicio")
    return next()
  }

  next()
})

const Coupon: Model<Icoupon> = model("Coupon", CouponSchema)

export default Coupon
