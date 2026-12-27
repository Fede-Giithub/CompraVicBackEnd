// Pagos online con Mercado Pago Checkout Pro (Fase 2 / Paso 2C)
// Se monta en /payments
//
// POST http://localhost:3000/payments/preference   (usuario logueado o invitado)
// POST http://localhost:3000/payments/webhook      (Mercado Pago, sin token)
//
// La preferencia usa optionalUserMiddleware, igual que las órdenes: el token no
// es obligatorio (una orden de invitado no tiene usuario), pero si viene se
// valida y la orden tiene que ser del usuario logueado.
// El webhook NO lleva token: lo llama Mercado Pago. Se valida con la firma
// (header x-signature) cuando MP_WEBHOOK_SECRET está configurado, y el estado
// real del pago siempre se consulta a la API de Mercado Pago.

import { Router } from "express"
import paymentController from "../controllers/paymentController"
import { optionalUserMiddleware } from "../middleware/userMiddleware"

const paymentRouter = Router()

// Link de pago (Checkout Pro) de una orden pendiente
paymentRouter.post("/preference", optionalUserMiddleware, paymentController.createPreference)

// Notificaciones de Mercado Pago (cambios de estado de los pagos)
paymentRouter.post("/webhook", paymentController.webhook)

export default paymentRouter
