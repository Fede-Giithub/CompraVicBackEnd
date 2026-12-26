import { Types } from "mongoose"

interface Icategory {
  name: string
  slug: string
  description: string
  image?: string
  // Categoría padre (permite armar un árbol de categorías)
  parent?: Types.ObjectId | null
  order: number
  active: boolean
  createdAt?: Date
  updatedAt?: Date
}

export default Icategory
