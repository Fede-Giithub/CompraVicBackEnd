// Copiloto de IA para el panel de administración (Fase 4 / Etapa 4C)
// Se monta en /admin/ai
//
// POST http://localhost:3000/admin/ai/generate-product-copy
//   body: { name, category, keywords? } (keywords: texto separado por comas o lista)
//   -> { success: true, data: { description, tags, suggestedDiscountText } }
//
// Solo admin: userMiddleware valida el token y requireRole corta al resto.
// Cada llamada gasta tokens del LLM, así que tiene su propio rate limit por
// admin (ADMIN_AI_RATE_LIMIT_MAX / ADMIN_AI_RATE_LIMIT_WINDOW_MINUTES). El
// limitador va después de userMiddleware para poder contar por usuario.

import { Router } from "express"
import AdminAiController from "../controllers/adminAiController"
import { adminAiLimiter } from "../middleware/rateLimitMiddleware"
import userMiddleware, { requireRole } from "../middleware/userMiddleware"

const adminAiRouter = Router()

adminAiRouter.post(
  "/generate-product-copy",
  userMiddleware,
  requireRole("admin"),
  adminAiLimiter,
  AdminAiController.generateProductCopy
)

export default adminAiRouter
