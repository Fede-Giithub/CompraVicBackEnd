import rateLimit from "express-rate-limit"
import env from "../config/env"

interface RateLimiterOptions {
  windowMinutes: number
  max: number
}

// Fábrica de limitadores: ventana y máximo se configuran por variables de entorno
const createRateLimiter = ({ windowMinutes, max }: RateLimiterOptions) =>
  rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    limit: max,
    standardHeaders: true, // cabeceras RateLimit-*
    legacyHeaders: false, // sin las viejas X-RateLimit-*
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        error: `Límite alcanzado: ${max} solicitudes cada ${windowMinutes} minutos.`
      })
    }
  })

const authOptions: RateLimiterOptions = {
  windowMinutes: env.AUTH_RATE_LIMIT_WINDOW_MINUTES,
  max: env.AUTH_RATE_LIMIT_MAX
}

// Un limitador por endpoint para que login, registro y create-admin
// no compartan el mismo contador
export const registerLimiter = createRateLimiter(authOptions)
export const loginLimiter = createRateLimiter(authOptions)
export const createAdminLimiter = createRateLimiter(authOptions)

// Recuperación de contraseña (Fase 3 / Etapa 3A): endpoints públicos, cada uno
// con su propio contador para que no se pisen entre sí
export const forgotPasswordLimiter = createRateLimiter(authOptions)
export const resetPasswordLimiter = createRateLimiter(authOptions)

// /email/send era público y sin límite: vector directo de spam
export const emailLimiter = createRateLimiter({
  windowMinutes: env.EMAIL_RATE_LIMIT_WINDOW_MINUTES,
  max: env.EMAIL_RATE_LIMIT_MAX
})

export const aiLimiter = createRateLimiter({
  windowMinutes: env.AI_RATE_LIMIT_WINDOW_MINUTES,
  max: env.AI_RATE_LIMIT_MAX
})

// Validación pública de cupones (Fase 3 / Etapa 3B): es un endpoint sin login
// que consulta la base en cada llamada, así que se limita con su propio contador
// (más permisivo que login, porque el carrito puede validar varias veces)
export const couponValidateLimiter = createRateLimiter({
  windowMinutes: env.COUPON_RATE_LIMIT_WINDOW_MINUTES,
  max: env.COUPON_RATE_LIMIT_MAX
})

export { createRateLimiter }
export default loginLimiter
