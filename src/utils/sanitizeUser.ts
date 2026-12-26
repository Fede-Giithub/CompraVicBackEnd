import IUser from "../interfaces/Iuser"

export interface SanitizedUser {
  id: string
  email: string
  role: IUser["role"]
}

// Devuelve solo los datos públicos del usuario: nunca el hash de la contraseña
export const sanitizeUser = (user: {
  _id: unknown
  email: string
  role: IUser["role"]
}): SanitizedUser => ({
  id: String(user._id),
  email: user.email,
  role: user.role
})
