import { model, Model, Schema } from "mongoose"
import IAddress from "../interfaces/Iaddress"
import IUser from "../interfaces/Iuser"

// Subdocumento de dirección (Fase 3 / Etapa 3A): cada dirección tiene su propio
// _id, que es el addressId que usa el frontend para editarla o borrarla
const addressSchema = new Schema<IAddress>({
  alias: { type: String, required: true, trim: true, maxlength: 50 },
  street: { type: String, required: true, trim: true, maxlength: 120 },
  number: { type: String, required: true, trim: true, maxlength: 20 },
  apartment: { type: String, trim: true, maxlength: 20, default: "" },
  postalCode: { type: String, required: true, trim: true, maxlength: 20 },
  city: { type: String, required: true, trim: true, maxlength: 60 },
  province: { type: String, required: true, trim: true, maxlength: 60 },
  isDefault: { type: Boolean, default: false }
})

const userSchema = new Schema<IUser>({
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  // Perfil (Fase 3 / Etapa 3A): con default "" los usuarios ya registrados no
  // necesitan migración
  name: { type: String, trim: true, maxlength: 80, default: "" },
  phone: { type: String, trim: true, maxlength: 30, default: "" },
  role: { type: String, enum: ["user", "admin"], default: "user" },
  // Cuenta activa (Fase 3 / Etapa 3A): las suspendidas no pueden loguearse ni
  // seguir usando un token ya emitido
  active: { type: Boolean, default: true },
  // Favoritos (Fase 1 / Etapa 1C): se guarda la referencia al producto, no una copia
  favorites: { type: [{ type: Schema.Types.ObjectId, ref: "Product" }], default: [] },
  // Direcciones de envío (Fase 3 / Etapa 3A)
  addresses: { type: [addressSchema], default: [] },
  // Recuperación de contraseña (Fase 3 / Etapa 3A): select: false para que estos
  // campos nunca salgan en un find normal (solo se consultan explícitamente)
  resetPasswordToken: { type: String, select: false, default: null },
  resetPasswordExpires: { type: Date, select: false, default: null }
}, {
  versionKey: false
})

const User: Model<IUser> = model("User", userSchema)

export default User