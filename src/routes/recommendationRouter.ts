// Recomendaciones del catálogo (Fase 4 / Etapa 4C)
// Se monta en /recommendations
//
// GET http://localhost:3000/recommendations
//
// El token es opcional: con usuario se personaliza con sus compras previas, sin
// token responde los más vendidos / destacados. Nunca gasta tokens de IA.

import { Router } from "express"
import RecommendationController from "../controllers/recommendationController"
import { optionalUserMiddleware } from "../middleware/userMiddleware"

const recommendationRouter = Router()

recommendationRouter.get("/", optionalUserMiddleware, RecommendationController.getHomeRecommendations)

export default recommendationRouter
