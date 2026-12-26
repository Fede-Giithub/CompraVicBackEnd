// Reseñas de productos (Fase 1 / Etapa 1C)
//
// Cada vez que una reseña se crea, se edita o se elimina se recalcula el
// promedio del producto con recalculateProductRating (services/reviewService).

import { NextFunction, Request, Response } from "express"
import { FilterQuery, Types } from "mongoose"
import AppError from "../errors/AppError"
import Ireview from "../interfaces/Ireview"
import Product from "../model/ProductModel"
import Review from "../model/ReviewModel"
import { recalculateProductRating } from "../services/reviewService"
import { cleanQuery } from "../utils/cleanQuery"
import { assertValidObjectId } from "../utils/objectId"
import { publicAuthorName } from "../utils/publicAuthorName"
import { createReviewSchema, reviewQuerySchema, updateReviewSchema } from "../validators/reviewValidator"

// El autor viaja populado solo con el email: la API expone únicamente la parte
// local (publicAuthorName), nunca el email completo
const REVIEW_POPULATE = { path: "user", select: "email" }

// Documento tal como sale de Mongoose con el autor populado y .lean()
interface LeanReview {
  _id: unknown
  user: Types.ObjectId | { _id?: unknown; email?: string | null } | null
  product: unknown
  rating: number
  comment?: string
  approved: boolean
  createdAt?: Date
  updatedAt?: Date
}

// Respuesta pública de una reseña: se reemplaza el autor populado por { _id, name }
const toPublicReview = (review: LeanReview) => {
  const author = (review.user ?? null) as { _id?: unknown; email?: string | null } | null

  return {
    _id: review._id,
    user: {
      _id: author?._id ?? review.user,
      name: publicAuthorName(author?.email)
    },
    product: review.product,
    rating: review.rating,
    comment: review.comment ?? "",
    approved: review.approved,
    createdAt: review.createdAt,
    updatedAt: review.updatedAt
  }
}

// Las reseñas solo se pueden pedir/crear sobre productos públicos
const assertPublicProduct = async (productId: string): Promise<void> => {
  const exists = await Product.exists({ _id: productId, active: true, deletedAt: null })

  if (!exists) {
    throw AppError.notFound("Producto no encontrado")
  }
}

// Solo el autor de la reseña o un admin pueden editarla o eliminarla
const assertCanModifyReview = (userId: string, role: string, authorId: string): void => {
  if (role === "admin" || authorId === userId) return

  throw AppError.forbidden("Solo el autor de la reseña o un admin pueden modificarla")
}

class reviewController {
  // GET http://localhost:3000/products/:id/reviews?page=&limit=
  // Ruta pública: reseñas aprobadas del producto, paginadas y más nuevas primero
  static getProductReviews = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const productId = req.params.id as string

      assertValidObjectId(productId)

      await assertPublicProduct(productId)

      const { page, limit } = reviewQuerySchema.parse(cleanQuery(req.query))
      const filter: FilterQuery<Ireview> = { product: productId, approved: true }
      const skip = (page - 1) * limit

      const [reviews, total] = await Promise.all([
        Review.find(filter)
          .populate(REVIEW_POPULATE)
          // El _id desempata para que la paginación sea estable
          .sort({ createdAt: -1, _id: 1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        Review.countDocuments(filter)
      ])

      res.json({
        success: true,
        data: reviews.map((review) => toPublicReview(review as LeanReview)),
        meta: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/products/:id/reviews (usuario logueado)
  // body: { "rating": 5, "comment": "Excelente" } - una sola reseña por usuario y producto
  static addReview = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const productId = req.params.id as string

      assertValidObjectId(productId)

      const userId = req.user?.id

      if (!userId) {
        throw AppError.unauthorized("El token es requerido")
      }

      await assertPublicProduct(productId)

      const data = createReviewSchema.parse(req.body ?? {})

      // El índice único { user, product } también lo impide, pero así el mensaje es claro
      const alreadyReviewed = await Review.exists({ user: userId, product: productId })

      if (alreadyReviewed) {
        throw AppError.conflict("Ya publicaste una reseña para este producto")
      }

      const review = await Review.create({
        user: userId,
        product: productId,
        rating: data.rating,
        comment: data.comment ?? ""
      })

      await recalculateProductRating(productId)

      const populated = await Review.findById(review._id).populate(REVIEW_POPULATE).lean()

      res.status(201).json({
        success: true,
        data: toPublicReview(populated as LeanReview)
      })
    } catch (error) {
      next(error)
    }
  }

  // PATCH http://localhost:3000/reviews/:id (autor de la reseña o admin)
  // body: { "rating": 4, "comment": "..." } - se actualiza solo lo que se envía
  static updateReview = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const reviewId = req.params.id as string

      assertValidObjectId(reviewId)

      const userId = req.user?.id

      if (!userId) {
        throw AppError.unauthorized("El token es requerido")
      }

      const review = await Review.findById(reviewId).lean()

      if (!review) {
        throw AppError.notFound("Reseña no encontrada")
      }

      assertCanModifyReview(userId, req.user?.role ?? "user", String(review.user))

      const data = updateReviewSchema.parse(req.body ?? {})
      const update: Record<string, unknown> = {}

      if (data.rating !== undefined) {
        update.rating = data.rating
      }

      if (data.comment !== undefined) {
        update.comment = data.comment
      }

      const updated = await Review.findByIdAndUpdate(reviewId, update, {
        new: true,
        runValidators: true
      })
        .populate(REVIEW_POPULATE)
        .lean()

      await recalculateProductRating(String(review.product))

      res.json({
        success: true,
        data: toPublicReview(updated as LeanReview)
      })
    } catch (error) {
      next(error)
    }
  }

  // DELETE http://localhost:3000/reviews/:id (autor de la reseña o admin)
  static deleteReview = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const reviewId = req.params.id as string

      assertValidObjectId(reviewId)

      const userId = req.user?.id

      if (!userId) {
        throw AppError.unauthorized("El token es requerido")
      }

      const review = await Review.findById(reviewId).populate(REVIEW_POPULATE).lean()

      if (!review) {
        throw AppError.notFound("Reseña no encontrada")
      }

      // Con el autor populado, el id del autor queda en user._id
      const author = review.user as { _id?: unknown } | null
      const authorId = String(author?._id ?? review.user)

      assertCanModifyReview(userId, req.user?.role ?? "user", authorId)

      await Review.deleteOne({ _id: reviewId })

      await recalculateProductRating(String(review.product))

      res.json({
        success: true,
        data: toPublicReview(review as LeanReview)
      })
    } catch (error) {
      next(error)
    }
  }
}

export default reviewController

