import { Types } from "mongoose"

// Dirección de envío del usuario (Fase 3 / Etapa 3A)
interface IAddress {
  // Es un subdocumento: Mongoose genera el _id solo y se usa como addressId en la API
  _id?: Types.ObjectId,
  alias: string,
  street: string,
  number: string,
  apartment?: string,
  postalCode: string,
  city: string,
  province: string,
  isDefault: boolean
}

export default IAddress
