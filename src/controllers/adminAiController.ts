// Copiloto de IA del panel (Fase 4 / Etapa 4C)
//
// POST /admin/ai/generate-product-copy  body: { name, category, keywords? }
//   -> { success: true, data: { description, tags, suggestedDiscountText } }
//
// Solo admin (el router lo protege con userMiddleware + requireRole). El front
// usa la respuesta para autocompletar el formulario de alta de producto.

import { NextFunction, Request, Response } from "express"
import env from "../config/env"
import AppError from "../errors/AppError"
import { generateProductCopy } from "../services/adminAiService"
import { productCopyRequestSchema } from "../validators/adminAiValidator"

class AdminAiController {
  // POST http://localhost:3000/admin/ai/generate-product-copy
  static generateProductCopy = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      if (!env.aiConfigured) {
        throw AppError.unavailable("El copiloto de IA no está configurado")
      }

      const input = productCopyRequestSchema.parse(req.body ?? {})
      const data = await generateProductCopy(input)

      res.json({
        success: true,
        data
      })
    } catch (error) {
      next(error)
    }
  }
}

export default AdminAiController
