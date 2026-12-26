import { model, Model, Schema } from "mongoose"
import IUser from "../interfaces/Iuser"

const userSchema = new Schema<IUser>({
  email: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  role: { type: String, enum: ["user", "admin"], default: "user" },
  // Favoritos (Fase 1 / Etapa 1C): se guarda la referencia al producto, no una copia
  favorites: { type: [{ type: Schema.Types.ObjectId, ref: "Product" }], default: [] }
}, {
  versionKey: false
})

const User: Model<IUser> = model("User", userSchema)

export default User