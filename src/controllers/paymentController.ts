// Pagos online con Mercado Pago Checkout Pro (Fase 2 / Paso 2C)
//
// POST /payments/preference: crea la preferencia de una orden pendiente y
// devuelve el link de pago (initPoint) al que hay que redirigir al comprador.
//
// POST /payments/webhook: lo llama Mercado Pago en cada cambio de pago. Se
// responde 200 al instante (si tarda o responde error, Mercado Pago reintenta)
// y el pago se procesa después en segundo plano: se consulta el pago REAL a la
// API y, si está aprobado, la orden pasa a "paid". No requiere token.

import { NextFunction, Request, Response } from "express"
import { createPaymentPreference, isWebhookSignatureValid, processPaymentNotification } from "../services/paymentService"
import { assertValidObjectId } from "../utils/objectId"
import { createPreferenceSchema } from "../validators/paymentValidator"

// Datos que se pueden leer de una notificación de Mercado Pago
interface PaymentNotification {
  // data.id del pago (solo cuando la notificación es de un pago)
  paymentId: string | null
  // data.id tal como llegó: es el valor que firma Mercado Pago
  dataId: string | null
}

// La query string de Express puede traer string, array u objeto anidado
const firstString = (value: unknown): string | null => {
  if (Array.isArray(value)) return firstString(value[0])
  if (typeof value === "number") return String(value)
  if (typeof value === "string" && value.trim() !== "") return value.trim()

  return null
}

// Mercado Pago notifica de dos formas: por el body
// ({ type: "payment", action: "payment.created", data: { id } }) o por la query
// string (?type=payment&data.id=123). Se aceptan las dos.
const parseNotification = (req: Request): PaymentNotification => {
  const body = (req.body ?? {}) as { type?: unknown; action?: unknown; data?: { id?: unknown } }
  const query = req.query as Record<string, unknown>

  // El tipo puede venir en la query (webhook o notificación vieja tipo IPN:
  // type / topic) o en el body
  const type = firstString(query.type) ?? firstString(body.type) ?? firstString(query.topic)
  const action = firstString(body.action)

  // data.id puede venir en la query ("data.id"), en el body (data.id) o, en las
  // notificaciones viejas (IPN), como "id"
  const dataId = firstString(query["data.id"]) ?? firstString(body.data?.id) ?? firstString(query.id)

  // Las notificaciones de tipo merchant_order también traen data.id, pero es el
  // id de la orden de compra de Mercado Pago, no el de un pago: se ignoran
  const isPayment = type === "payment" || (!type && Boolean(action?.startsWith("payment.")))

  return { paymentId: isPayment ? dataId : null, dataId }
}

class paymentController {
  // POST http://localhost:3000/payments/preference
  // body: { orderId }  (token opcional: obligatorio si la orden es de un usuario)
  static createPreference = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const { orderId } = createPreferenceSchema.parse(req.body ?? {})

      assertValidObjectId(orderId, "ID de orden inválido")

      const preference = await createPaymentPreference(orderId, {
        requester: { userId: req.user?.id ?? null, isAdmin: req.user?.role === "admin" }
      })

      res.status(201).json({ success: true, data: preference })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/payments/webhook
  // Lo llama Mercado Pago (no el front): sin token, se valida con la firma
  static webhook = async (req: Request, res: Response, next: NextFunction): Promise<void | Response> => {
    try {
      const notification = parseNotification(req)

      const signatureValid = isWebhookSignatureValid({
        xSignature: req.header("x-signature"),
        xRequestId: req.header("x-request-id"),
        dataId: notification.dataId
      })

      // Mercado Pago espera un 2xx rápido: si no, reintenta la notificación
      res.status(200).json({ success: true, received: true })

      if (!signatureValid || !notification.paymentId) return

      // El pago se consulta y se aplica en segundo plano: la respuesta ya salió.
      // Todo error se loguea acá (no hay un request esperando la respuesta).
      void processPaymentNotification(notification.paymentId).catch((error: unknown) => {
        console.error(
          `❌ Error al procesar la notificación del pago ${notification.paymentId}:`,
          error instanceof Error ? error.message : error
        )
      })
    } catch (error) {
      next(error)
    }
  }
}

export default paymentController
