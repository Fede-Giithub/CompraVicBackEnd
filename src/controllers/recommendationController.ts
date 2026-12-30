// Recomendaciones del catálogo (Fase 4 / Etapa 4C).
//
// GET /recommendations -> { success: true, data: Producto[], meta: { strategy, personalized } }
//
// No gasta tokens de IA: todo se resuelve con consultas a MongoDB (ver
// services/recommendationService).
// - Con token: hasta 6 productos de las categorías que compró antes, sin
//   repetir los que ya compró (si faltan, se completan con los más vendidos).
// - Invitado o sin compras: los más vendidos y, si faltan, los destacados.
//
// El token es opcional (optionalUserMiddleware lo valida si viene).

import { NextFunction, Request, Response } from "express"
import { getRecommendations } from "../services/recommendationService"

class RecommendationController {
  // GET http://localhost:3000/recommendations
  static getHomeRecommendations = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const result = await getRecommendations(req.user?.id ?? null)

      res.json({
        success: true,
        data: result.products,
        meta: {
          strategy: result.strategy,
          personalized: result.personalized
        }
      })
    } catch (error) {
      next(error)
    }
  }
}

export default RecommendationController
