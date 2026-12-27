// Cupones: gestión del panel de administración (Fase 3 / Etapa 3B)
// Se monta en /admin/coupons

// GET    http://localhost:3000/admin/coupons?q=&active=&page=&limit=
// GET    http://localhost:3000/admin/coupons/:id
// POST   http://localhost:3000/admin/coupons
// PATCH  http://localhost:3000/admin/coupons/:id
// DELETE http://localhost:3000/admin/coupons/:id

import { Router } from "express"
import CouponController from "../controllers/couponController"
import userMiddleware, { requireRole } from "../middleware/userMiddleware"

const adminCouponRouter = Router()

// userMiddleware valida el token y requireRole corta a cualquiera que no sea admin
adminCouponRouter.get("/", userMiddleware, requireRole("admin"), CouponController.getCoupons)
adminCouponRouter.get("/:id", userMiddleware, requireRole("admin"), CouponController.getCoupon)
adminCouponRouter.post("/", userMiddleware, requireRole("admin"), CouponController.createCoupon)
adminCouponRouter.patch("/:id", userMiddleware, requireRole("admin"), CouponController.updateCoupon)
adminCouponRouter.delete("/:id", userMiddleware, requireRole("admin"), CouponController.deleteCoupon)

export default adminCouponRouter
