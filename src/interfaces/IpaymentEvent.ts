import { Types } from "mongoose"

// Resultado de procesar una notificación de pago (Fase 2 / Paso 2C).
// Se exporta como constante para que el modelo (enum) y el servicio usen
// exactamente la misma lista.
export const PAYMENT_EVENT_OUTCOMES = [
  // Se reclamó la notificación pero el proceso todavía no terminó
  "processing",
  // El pago fue aprobado y la orden pasó de "pending" a "paid"
  "order_paid",
  // El pago no está aprobado (pending, in_process, rejected, cancelled, ...)
  "not_approved",
  // El external_reference no es un id válido o la orden no existe
  "order_not_found",
  // La orden existe pero ya no está pendiente de pago (pagada con otro pago o cancelada)
  "order_not_pending"
] as const

export type PaymentEventOutcome = (typeof PAYMENT_EVENT_OUTCOMES)[number]

// Registro de cada notificación de Mercado Pago procesada. El paymentId es
// único: es el "candado" que hace que un webhook repetido (o dos simultáneos)
// no pague la orden dos veces.
interface IpaymentEvent {
  paymentId: string
  orderId?: Types.ObjectId | null
  // Estado REAL del pago según Mercado Pago: approved, pending, rejected, ...
  status: string
  statusDetail?: string | null
  // external_reference que trae el pago (el _id de la orden en este backend)
  externalReference?: string | null
  // Monto que informó Mercado Pago (transaction_amount)
  amount?: number | null
  outcome: PaymentEventOutcome
  processedAt?: Date
  createdAt?: Date
  updatedAt?: Date
}

export default IpaymentEvent
