import { Types } from "mongoose"

// Imagen del producto: `url` es el nombre del archivo en /uploads o una URL externa
export interface IProductImage {
  url: string
  alt?: string
  order: number
}

interface Iproduct {
  name: string
  slug: string
  sku?: string | null
  description: string
  stock: number
  category: Types.ObjectId
  price: number
  discountPrice?: number | null
  // Se deriva de price y discountPrice (no se envía desde el cliente)
  discountPercent?: number
  images: IProductImage[]
  tags: string[]
  featured: boolean
  active: boolean
  // Reseñas (Etapa 1C): los mantiene reviewService cada vez que cambia una reseña
  ratingAverage?: number
  ratingCount?: number
  // Soft delete: si tiene fecha el producto está "eliminado" pero no se borra de la base
  deletedAt?: Date | null
  createdAt?: Date
  updatedAt?: Date
}

// Forma que devuelve la API cuando la categoría viene populada
export interface IPopulatedCategory {
  _id: Types.ObjectId
  name: string
  slug: string
}

export type IproductWithCategory = Omit<Iproduct, "category"> & {
  category: Types.ObjectId | IPopulatedCategory | null
}

export default Iproduct