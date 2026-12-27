import { Types } from "mongoose"
import IAddress from "./Iaddress"

interface IUser {
  email: string,
  password: string,
  // Datos de perfil (Fase 3 / Etapa 3A): opcionales para no romper usuarios viejos
  name?: string,
  phone?: string,
  role: "user" | "admin",
  // Cuenta activa: si es false (suspendida) no puede iniciar sesión ni usar el token
  active: boolean,
  // Productos guardados por el usuario (Fase 1 / Etapa 1C)
  favorites: Types.ObjectId[],
  // Direcciones de envío (Fase 3 / Etapa 3A)
  addresses: IAddress[],
  // Recuperación de contraseña (Fase 3 / Etapa 3A): se guarda el hash SHA-256 del
  // token, nunca el token que viaja en el mail
  resetPasswordToken?: string | null,
  resetPasswordExpires?: Date | null
}

export default IUser