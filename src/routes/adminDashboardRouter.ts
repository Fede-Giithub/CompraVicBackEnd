// Dashboard de métricas de negocio (Fase 3 / Etapa 3C)
// Se monta en /admin/dashboard

// GET http://localhost:3000/admin/dashboard?from=&to=

import { Router } from "express"
import DashboardController from "../controllers/dashboardController"
import userMiddleware, { requireRole } from "../middleware/userMiddleware"

const adminDashboardRouter = Router()

// userMiddleware valida el token y requireRole corta a cualquiera que no sea admin
adminDashboardRouter.get(
  "/",
  userMiddleware,
  requireRole("admin"),
  DashboardController.getDashboard
)

export default adminDashboardRouter
