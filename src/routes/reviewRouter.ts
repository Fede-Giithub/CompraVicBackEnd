// Reseñas de productos (Fase 1 / Etapa 1C)
// Se monta en /reviews. El alta y el listado están en productRouter
// (/products/:id/reviews) porque cuelgan del producto.

// PATCH  http://localhost:3000/reviews/:id
// DELETE http://localhost:3000/reviews/:id

import { Router } from "express"
import reviewController from "../controllers/reviewController"
import userMiddleware from "../middleware/userMiddleware"

const reviewRouter = Router()

// El controller valida que sea el autor de la reseña o un admin
reviewRouter.patch("/:id", userMiddleware, reviewController.updateReview)
reviewRouter.delete("/:id", userMiddleware, reviewController.deleteReview)

export default reviewRouter
