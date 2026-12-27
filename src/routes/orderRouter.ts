// Órdenes de compra (Fase 2 / Paso 2B + cupones de la Fase 3 / Etapa 3B)
// Se monta en /orders
//
// POST  http://localhost:3000/orders              (usuario logueado o invitado)
// GET   http://localhost:3000/orders/my           (usuario logueado)
// GET   http://localhost:3000/orders/:id          (dueño de la orden o admin)
// GET   http://localhost:3000/orders              (admin)
// PATCH http://localhost:3000/orders/:id/status   (admin)
//
// POST / usa optionalUserMiddleware, igual que el carrito: el token no es
// obligatorio (el invitado se identifica con x-session-id), pero si viene se
// valida. /my y /:id exigen token y el listado completo y el cambio de estado
// son solo para admin.
// Body de POST /: { buyer, shippingAddress, paymentMethod, paymentId?, couponCode? }
// OJO con el orden de las rutas: /my se declara ANTES de /:id para que el param
// no capture "my" como si fuera un id.

import { Router } from "express"
import orderController from "../controllers/orderController"
import userMiddleware, { optionalUserMiddleware, requireRole } from "../middleware/userMiddleware"

const orderRouter = Router()

// Confirmar la compra con el carrito activo (lo vacía y descuenta el stock)
orderRouter.post("/", optionalUserMiddleware, orderController.createOrder)

// Órdenes del usuario logueado (antes de /:id)
orderRouter.get("/my", userMiddleware, orderController.getMyOrders)

// Panel: listado completo con filtro opcional por estado
orderRouter.get("/", userMiddleware, requireRole("admin"), orderController.listOrders)

// Detalle de una orden: solo el dueño o un admin
orderRouter.get("/:id", userMiddleware, orderController.getOrderById)

// Panel: cambio de estado (pasar a "cancelled" reintegra el stock)
orderRouter.patch(
  "/:id/status",
  userMiddleware,
  requireRole("admin"),
  orderController.updateOrderStatus
)

export default orderRouter
