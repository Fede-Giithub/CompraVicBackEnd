import { Router } from "express"
import AuthController from "../controllers/userController"
import {
  createAdminLimiter,
  forgotPasswordLimiter,
  loginLimiter,
  registerLimiter,
  resetPasswordLimiter
} from "../middleware/rateLimitMiddleware"
import userMiddleware, { requireRole } from "../middleware/userMiddleware"

const userRouter = Router()

// http://localhost:3000/auth/register
userRouter.post("/register", registerLimiter, AuthController.register)
// http://localhost:3000/auth/login
userRouter.post("/login", loginLimiter, AuthController.login)
// http://localhost:3000/auth/create-admin (solo admin)
userRouter.post(
  "/create-admin",
  userMiddleware,
  requireRole("admin"),
  createAdminLimiter,
  AuthController.createAdmin
)

// ---- Perfil y sesión del usuario logueado (Fase 3 / Etapa 3A) ----
// userMiddleware valida el token, que el usuario exista y que la cuenta siga activa
// http://localhost:3000/auth/me
userRouter.get("/me", userMiddleware, AuthController.me)
userRouter.patch("/me", userMiddleware, AuthController.updateMe)
// http://localhost:3000/auth/change-password
userRouter.post("/change-password", userMiddleware, AuthController.changePassword)

// ---- Recuperación de contraseña (Fase 3 / Etapa 3A) ----
// Endpoints públicos, cada uno con su propio rate limit
// http://localhost:3000/auth/forgot-password
userRouter.post("/forgot-password", forgotPasswordLimiter, AuthController.forgotPassword)
// http://localhost:3000/auth/reset-password
userRouter.post("/reset-password", resetPasswordLimiter, AuthController.resetPassword)

export default userRouter
