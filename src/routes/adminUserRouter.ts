// Gestión de usuarios del panel de administración (Fase 3 / Etapa 3B)
// Se monta en /admin/users

// GET   http://localhost:3000/admin/users?q=&role=&active=&page=&limit=
// PATCH http://localhost:3000/admin/users/:id/status   body: { active }
// PATCH http://localhost:3000/admin/users/:id/role     body: { role }

import { Router } from "express"
import AdminUserController from "../controllers/adminUserController"
import userMiddleware, { requireRole } from "../middleware/userMiddleware"

const adminUserRouter = Router()

// userMiddleware valida el token y requireRole corta a cualquiera que no sea admin
adminUserRouter.get("/", userMiddleware, requireRole("admin"), AdminUserController.getUsers)
adminUserRouter.patch(
  "/:id/status",
  userMiddleware,
  requireRole("admin"),
  AdminUserController.updateStatus
)
adminUserRouter.patch("/:id/role", userMiddleware, requireRole("admin"), AdminUserController.updateRole)

export default adminUserRouter
