import rateLimit, { ipKeyGenerator } from "express-rate-limit"
import { Request } from "express"
import env from "../config/env"

interface RateLimiterOptions {
  windowMinutes: number
  max: number
  // Clave del contador. Si no se pasa, express-rate-limit usa la IP del request.
  keyGenerator?: (req: Request) => string
}

// Fábrica de limitadores: ventana y máximo se configuran por variables de entorno
const createRateLimiter = ({ windowMinutes, max, keyGenerator }: RateLimiterOptions) =>
  rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    limit: max,
    standardHeaders: true, // cabeceras RateLimit-*
    legacyHeaders: false, // sin las viejas X-RateLimit-*
    ...(keyGenerator ? { keyGenerator } : {}),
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

// Chat con IA (Fase 4 / Etapa 4A): el límite por IP de aiLimiter no alcanza
// para cuidar los tokens, porque una misma conversación puede venir de muchas
// IPs (o una IP puede abrir muchas sesiones). Este contador es por sesión de
// chat + IP: el sessionId viaja en el body o en el header x-session-id, y si no
// viene se usa "anon", así el límite sigue aplicando por IP.
const chatSessionKey = (req: Request): string => {
  const body = req.body as { sessionId?: unknown } | undefined
  const header = req.headers["x-session-id"]

  const fromBody = typeof body?.sessionId === "string" ? body.sessionId.trim() : ""
  const fromHeader = typeof header === "string" ? header.trim() : ""
  // Se recorta el id a 100 caracteres: la clave del contador no puede crecer
  // con lo que mande el cliente (el límite corre antes de la validación de Zod)
  const sessionId = (fromBody || fromHeader || "anon").slice(0, 100)

  return `${sessionId}:${ipKeyGenerator(req.ip ?? "")}`
}

export const aiChatSessionLimiter = createRateLimiter({
  windowMinutes: env.AI_SESSION_RATE_LIMIT_WINDOW_MINUTES,
  max: env.AI_SESSION_RATE_LIMIT_MAX,
  keyGenerator: chatSessionKey
})

// Copiloto de IA del panel (Fase 4 / Etapa 4C): cada llamada gasta tokens, así
// que tiene su propio contador. Va después de userMiddleware, entonces la clave
// es el admin que pide (si por algún motivo no hubiera usuario, cae a la IP).
const adminAiKey = (req: Request): string => {
  const userId = req.user?.id

  return userId ? `admin:${userId}` : ipKeyGenerator(req.ip ?? "")
}

export const adminAiLimiter = createRateLimiter({
  windowMinutes: env.ADMIN_AI_RATE_LIMIT_WINDOW_MINUTES,
  max: env.ADMIN_AI_RATE_LIMIT_MAX,
  keyGenerator: adminAiKey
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
