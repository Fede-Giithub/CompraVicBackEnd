// Favoritos del usuario logueado (Fase 1 / Etapa 1C)
//
// En User se guardan solo las referencias (ObjectId) a los productos: el
// catálogo se lee siempre de Product, así un cambio de precio o una baja se
// reflejan solos en los favoritos.

import { NextFunction, Request, Response } from "express"
import { Types } from "mongoose"
import AppError from "../errors/AppError"
import Product from "../model/ProductModel"
import User from "../model/UserModel"
import { assertValidObjectId } from "../utils/objectId"

// Los favoritos se devuelven como productos con la categoría populada (igual que
// el resto de las respuestas de productos). El "match" descarta los productos
// que ya no están visibles en el catálogo público (inactivos o con soft delete).
const FAVORITES_POPULATE = {
  path: "favorites",
  match: { active: true, deletedAt: null },
  populate: { path: "category", select: "name slug" }
}

class favoriteController {
  // GET http://localhost:3000/users/me/favorites
  // Productos favoritos del usuario, populados y solo los activos
  static getFavorites = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = req.user?.id

      if (!userId) {
        throw AppError.unauthorized("El token es requerido")
      }

      const user = await User.findById(userId).select("favorites").populate(FAVORITES_POPULATE).lean()

      if (!user) {
        throw AppError.unauthorized("La sesión ya no es válida")
      }

      // populate deja null cuando el producto referenciado ya no existe (hard delete)
      const favorites = ((user.favorites ?? []) as unknown[]).filter(Boolean)

      res.json({
        success: true,
        data: favorites
      })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/users/me/favorites/:productId
  // Toggle: si el producto ya está en favoritos lo quita y, si no está, lo agrega
  static toggleFavorite = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = req.user?.id

      if (!userId) {
        throw AppError.unauthorized("El token es requerido")
      }

      const productId = req.params.productId as string

      assertValidObjectId(productId, "ID de producto inválido")

      // Solo se pueden guardar productos visibles en el catálogo público
      const product = await Product.findOne({ _id: productId, active: true, deletedAt: null })
        .select("_id")
        .lean()

      if (!product) {
        throw AppError.notFound("Producto no encontrado")
      }

      const user = await User.findById(userId).select("favorites").lean()

      if (!user) {
        throw AppError.unauthorized("La sesión ya no es válida")
      }

      const isFavorite = (user.favorites ?? []).some((id) => String(id) === productId)

      // $addToSet / $pull evitan duplicados aunque lleguen dos pedidos a la vez
      const update = isFavorite
        ? { $pull: { favorites: new Types.ObjectId(productId) } }
        : { $addToSet: { favorites: new Types.ObjectId(productId) } }

      const updatedUser = await User.findByIdAndUpdate(userId, update, { new: true })
        .select("favorites")
        .lean()

      res.json({
        success: true,
        data: {
          productId,
          favorite: !isFavorite,
          favoritesCount: updatedUser?.favorites?.length ?? 0
        }
      })
    } catch (error) {
      next(error)
    }
  }
}

export default favoriteController
