import { Types } from "mongoose"

interface IUser {
  email: string,
  password: string,
  role: "user" | "admin",
  // Productos guardados por el usuario (Fase 1 / Etapa 1C)
  favorites: Types.ObjectId[]
}

export default IUser