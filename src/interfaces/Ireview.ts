import { Types } from "mongoose"

// Reseña de un producto (Fase 1 / Etapa 1C): una sola por usuario y producto
interface Ireview {
  user: Types.ObjectId
  product: Types.ObjectId
  rating: number
  comment: string
  approved: boolean
  createdAt?: Date
  updatedAt?: Date
}

// Forma que devuelve la API cuando el autor viene populado
export interface IPopulatedReviewUser {
  _id: Types.ObjectId
  email: string
}

export default Ireview
