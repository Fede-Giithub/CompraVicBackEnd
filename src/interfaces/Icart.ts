import { Types } from "mongoose"

// Un ítem del carrito (Fase 2 / Paso 2A): la referencia al producto, la cantidad
// elegida y el precio que tenía el producto cuando se agregó (priceSnapshot).
// El snapshot no se usa para cobrar: sirve para avisar si el precio cambió.
export interface ICartItem {
  product: Types.ObjectId
  quantity: number
  priceSnapshot: number
}

interface Icart {
  // El carrito es de un usuario logueado o de una sesión de invitado, nunca de los dos
  user?: Types.ObjectId | null
  // Id de sesión del invitado (lo genera el front y viaja en el header x-session-id)
  sessionId?: string | null
  items: ICartItem[]
  createdAt?: Date
  updatedAt?: Date
}

export default Icart
