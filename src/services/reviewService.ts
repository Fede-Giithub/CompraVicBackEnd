// Recálculo del promedio de reseñas de un producto (Fase 1 / Etapa 1C).
//
// ratingAverage y ratingCount viven en Product para poder mostrar y ordenar por
// calificación sin agregar las reseñas en cada consulta. Se recalculan desde
// cero (no se incrementan) cada vez que una reseña se crea, se edita o se
// elimina, así el valor nunca queda desfasado aunque se borren reseñas viejas.

import { Types } from "mongoose"
import Product from "../model/ProductModel"
import Review from "../model/ReviewModel"

// Decimales que se guardan en ratingAverage (4.3333... -> 4.3)
const RATING_DECIMALS = 1

export interface ProductRating {
  ratingAverage: number
  ratingCount: number
}

// Devuelve y persiste el promedio (0 a 5) y la cantidad de reseñas del producto
export const recalculateProductRating = async (
  productId: Types.ObjectId | string
): Promise<ProductRating> => {
  const [stats] = await Review.aggregate<{ average: number; count: number }>([
    // Solo las reseñas aprobadas cuentan para el promedio
    { $match: { product: new Types.ObjectId(String(productId)), approved: true } },
    { $group: { _id: null, average: { $avg: "$rating" }, count: { $sum: 1 } } }
  ])

  const ratingCount = stats?.count ?? 0
  const factor = 10 ** RATING_DECIMALS
  // Sin reseñas el promedio vuelve a 0 (no queda el último valor calculado)
  const ratingAverage = ratingCount > 0 ? Math.round((stats?.average ?? 0) * factor) / factor : 0

  await Product.updateOne({ _id: productId }, { ratingAverage, ratingCount })

  return { ratingAverage, ratingCount }
}
