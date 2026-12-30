// Configuración de la app Express (sin levantar el servidor): así se puede
// importar desde tests sin abrir un puerto.
// OJO: config/env debe ser el primer import para que el .env esté cargado.
import env from "./config/env"
import express, { Request, Response } from "express"
import cors, { CorsOptions } from "cors"
import helmet from "helmet"
import morgan from "morgan"
import fs from "node:fs"

import logger from "./config/logger"
import { UPLOADS_DIR } from "./config/paths"
import AppError from "./errors/AppError"
import { errorHandler, notFoundHandler } from "./middleware/errorMiddleware"
import { emailLimiter } from "./middleware/rateLimitMiddleware"
import authRouter from "./routes/userRouter"
import addressRouter from "./routes/addressRouter"
import adminCouponRouter from "./routes/adminCouponRouter"
import adminAiRouter from "./routes/adminAiRouter"
import adminDashboardRouter from "./routes/adminDashboardRouter"
import adminUserRouter from "./routes/adminUserRouter"
import cartRouter from "./routes/cartRouter"
import categoryRouter from "./routes/categoryRouter"
import couponRouter from "./routes/couponRouter"
import favoriteRouter from "./routes/favoriteRouter"
import orderRouter from "./routes/orderRouter"
import paymentRouter from "./routes/paymentRouter"
import productRouter from "./routes/productRouter"
import recommendationRouter from "./routes/recommendationRouter"
import reviewRouter from "./routes/reviewRouter"
import { airouter } from "./routes/aiRouter"
import emailService from "./services/emailService"

const app = express()

// No exponer que el backend corre sobre Express
app.disable("x-powered-by")

// CORS con allowlist: si CORS_ORIGINS está definido en el .env, solo se aceptan
// esos orígenes. Si no está definido, se permite cualquiera (útil en desarrollo).
const corsOptions: CorsOptions = {
  origin: (origin, callback) => {
    // Sin header Origin (Postman, curl, server-to-server) siempre se permite
    if (!origin || env.corsOrigins.length === 0) {
      return callback(null, true)
    }

    if (env.corsOrigins.includes(origin)) {
      return callback(null, true)
    }

    return callback(AppError.forbidden(`Origen no permitido por CORS: ${origin}`))
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  // x-session-id: identifica el carrito de los invitados
  allowedHeaders: ["Content-Type", "Authorization", "x-session-id"]
}

if (env.isProd && env.corsOrigins.length === 0) {
  console.warn("⚠️  CORS_ORIGINS no está definido: en producción se recomienda definir la allowlist")
}

// Cabeceras de seguridad (helmet)
app.use(
  helmet({
    // Las imágenes de /uploads las consume el front desde otro origen
    crossOriginResourcePolicy: { policy: "cross-origin" },
    // Es una API JSON: no se sirven documentos HTML que necesiten CSP
    contentSecurityPolicy: false
  })
)

app.use(cors(corsOptions))
app.use(express.json({ limit: env.JSON_BODY_LIMIT }))
app.use(express.urlencoded({ extended: true, limit: env.JSON_BODY_LIMIT }))

// Logs: a archivo diario (logger) y a consola en desarrollo
if (env.NODE_ENV !== "test") {
  app.use(logger)
  app.use(morgan("dev"))
}

// Archivos subidos (imágenes de productos)
fs.mkdirSync(UPLOADS_DIR, { recursive: true })
app.use("/uploads", express.static(UPLOADS_DIR))

// Healthcheck
app.get("/", (__: Request, res: Response) => {
  res.json({ status: true })
})

app.use("/auth", authRouter)
// http://localhost:3000/categories
app.use("/categories", categoryRouter)
// http://localhost:3000/products
app.use("/products", productRouter)
// http://localhost:3000/recommendations (Fase 4 / Etapa 4C: recomendados de la home)
app.use("/recommendations", recommendationRouter)
// http://localhost:3000/users/me/favorites (favoritos del usuario logueado)
app.use("/users", favoriteRouter)
// http://localhost:3000/users/me/addresses (direcciones de envío del usuario logueado)
app.use("/users/me/addresses", addressRouter)
// http://localhost:3000/reviews/:id (editar/eliminar una reseña)
app.use("/reviews", reviewRouter)
// http://localhost:3000/admin/users (panel admin: gestión de usuarios, solo admin)
app.use("/admin/users", adminUserRouter)
// http://localhost:3000/admin/coupons (panel admin: cupones, solo admin)
app.use("/admin/coupons", adminCouponRouter)
// http://localhost:3000/admin/dashboard (panel admin: métricas de negocio, solo admin)
app.use("/admin/dashboard", adminDashboardRouter)
// http://localhost:3000/admin/ai (panel admin: copiloto de IA, solo admin)
app.use("/admin/ai", adminAiRouter)
// http://localhost:3000/coupons/validate (validación pública del cupón desde el carrito)
app.use("/coupons", couponRouter)
// http://localhost:3000/cart (carrito persistente: usuario logueado o invitado)
app.use("/cart", cartRouter)
// http://localhost:3000/orders (órdenes de compra: nacen del carrito activo y aceptan cupón)
app.use("/orders", orderRouter)
// http://localhost:3000/payments (Mercado Pago Checkout Pro: preferencia + webhook)
app.use("/payments", paymentRouter)
// http://localhost:3000/ai/chat
app.use("/ai", airouter)
// enviar correo electrónico (con límite de envíos: antes era público y sin límite)
app.post("/email/send", emailLimiter, emailService)

// endpoint para el 404 - no se encuentra el recurso
app.use(notFoundHandler)
// manejo centralizado de errores (siempre al final)
app.use(errorHandler)

export default app
