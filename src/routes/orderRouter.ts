// Pedidos del usuario logueado (Fase 3 / Etapa 3B: checkout con cupones)
// Se monta en /orders

// POST http://localhost:3000/orders     body: { products: [{ productId, quantity }], couponCode? }
// GET  http://localhost:3000/orders/my?page=&limit=

import { Router } from "express"
import OrderController from "../controllers/orderController"
import userMiddleware from "../middleware/userMiddleware"

const orderRouter = Router()

// userMiddleware valida el token, que el usuario exista y que la cuenta siga activa
orderRouter.post("/", userMiddleware, OrderController.createOrder)
orderRouter.get("/my", userMiddleware, OrderController.getMyOrders)

export default orderRouter
