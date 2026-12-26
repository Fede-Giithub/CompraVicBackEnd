import { Router } from "express"
import AuthController from "../controllers/userController"
import {
  createAdminLimiter,
  loginLimiter,
  registerLimiter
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

export default userRouter
