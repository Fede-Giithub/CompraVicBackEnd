import IAddress from "../interfaces/Iaddress"
import IUser from "../interfaces/Iuser"

export interface SanitizedAddress {
  id: string
  alias: string
  street: string
  number: string
  apartment: string
  postalCode: string
  city: string
  province: string
  isDefault: boolean
}

export interface SanitizedUser {
  id: string
  email: string
  name: string
  phone: string
  role: IUser["role"]
  active: boolean
  addresses: SanitizedAddress[]
}

// Las direcciones se devuelven con `id` (string) en lugar del _id de Mongo,
// igual que el usuario: el frontend nunca manipula ObjectId
export const sanitizeAddress = (
  address: Partial<IAddress> & { _id?: unknown }
): SanitizedAddress => ({
  id: String(address._id ?? ""),
  alias: address.alias ?? "",
  street: address.street ?? "",
  number: address.number ?? "",
  apartment: address.apartment ?? "",
  postalCode: address.postalCode ?? "",
  city: address.city ?? "",
  province: address.province ?? "",
  isDefault: address.isDefault === true
})

// Devuelve solo los datos públicos del usuario: nunca el hash de la contraseña
// ni los campos de recuperación (resetPasswordToken / resetPasswordExpires)
export const sanitizeUser = (user: {
  _id: unknown
  email: string
  name?: string | null
  phone?: string | null
  role: IUser["role"]
  active?: boolean | null
  addresses?: Array<Partial<IAddress> & { _id?: unknown }>
}): SanitizedUser => ({
  id: String(user._id),
  email: user.email,
  name: user.name ?? "",
  phone: user.phone ?? "",
  role: user.role,
  // Los usuarios viejos no tienen el campo `active` guardado: se asume activo
  active: user.active !== false,
  addresses: (user.addresses ?? []).map(sanitizeAddress)
})

export interface AdminSanitizedUser {
  id: string
  email: string
  name: string
  phone: string
  role: IUser["role"]
  active: boolean
}

// Vista para el panel de administración (Fase 3 / Etapa 3B): los mismos datos
// públicos pero sin las direcciones, que en un listado son ruido y no se muestran
export const sanitizeAdminUser = (user: {
  _id: unknown
  email: string
  name?: string | null
  phone?: string | null
  role: IUser["role"]
  active?: boolean | null
}): AdminSanitizedUser => ({
  id: String(user._id),
  email: user.email,
  name: user.name ?? "",
  phone: user.phone ?? "",
  role: user.role,
  active: user.active !== false
})
