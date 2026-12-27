// Validación pública de cupones desde el carrito (Fase 3 / Etapa 3B)
// Se monta en /coupons

// POST http://localhost:3000/coupons/validate  body: { code, subtotal }

import { Router } from "express"
import CouponController from "../controllers/couponController"
import { couponValidateLimiter } from "../middleware/rateLimitMiddleware"

const couponRouter = Router()

// Público: el carrito valida el código antes de iniciar sesión / confirmar el pedido
couponRouter.post("/validate", couponValidateLimiter, CouponController.validateCoupon)

export default couponRouter
