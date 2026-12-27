// Pagos online con Mercado Pago Checkout Pro (Fase 2 / Paso 2C)
//
// Flujo completo:
//   1) POST /orders crea la orden en estado "pending" y descuenta el stock.
//   2) POST /payments/preference arma la preferencia de Checkout Pro para esa
//      orden y devuelve el link de pago (initPoint) al que se redirige al
//      comprador.
//   3) Mercado Pago avisa cada cambio de pago a POST /payments/webhook. Acá se
//      consulta el pago REAL a la API (nunca se confía en el body recibido) y,
//      si está aprobado, la orden pasa a "paid".
//
// El webhook es idempotente: Mercado Pago puede mandar la misma notificación
// varias veces o dos a la vez. Cada pago procesado queda en la colección de
// PaymentEvent con el paymentId único, que es el candado para no pagar la orden
// dos veces (ni duplicar la entrada del historial).

import MercadoPagoConfig, { Payment, Preference, WebhookSignatureValidator } from "mercadopago"
import { Types } from "mongoose"
import env from "../config/env"
import AppError from "../errors/AppError"
import Iorder from "../interfaces/Iorder"
import { PaymentEventOutcome } from "../interfaces/IpaymentEvent"
import Order from "../model/OrderModel"
import PaymentEvent from "../model/PaymentEventModel"
import { assertValidObjectId } from "../utils/objectId"
import { roundMoney } from "./orderService"

// Tipos del SDK derivados de los propios clientes: así no hace falta importar
// rutas internas de node_modules/mercadopago
type PreferenceBody = Parameters<Preference["create"]>[0]["body"]
type PreferenceResult = Awaited<ReturnType<Preference["create"]>>
type PaymentResult = Awaited<ReturnType<Payment["get"]>>

// Mercado Pago Argentina cobra en pesos
const CURRENCY_ID = "ARS"
// Id del ítem "extra" que representa el envío (no es un producto del catálogo)
const SHIPPING_ITEM_ID = "envio"
// Texto que le aparece al comprador en el resumen de la tarjeta (máx. 22)
const STATEMENT_DESCRIPTOR = "COMPRAVIC"
// Un registro de pago que quedó en "processing" más de este tiempo se considera
// un intento cortado y la notificación se puede volver a procesar
const PROCESSING_STALE_MS = 2 * 60 * 1000

// Cliente perezoso: se crea en el primer uso para que la app arranque aunque
// MP_ACCESS_TOKEN no esté configurado (los endpoints de /payments responden 503)
let mpClient: MercadoPagoConfig | null = null

const getClient = (): MercadoPagoConfig => {
  if (!env.MP_ACCESS_TOKEN) {
    throw AppError.unavailable("Mercado Pago no está configurado: falta MP_ACCESS_TOKEN en el .env")
  }

  if (!mpClient) {
    // Timeout corto: el webhook no puede quedar esperando a la API
    mpClient = new MercadoPagoConfig({
      accessToken: env.MP_ACCESS_TOKEN,
      options: { timeout: 8000 }
    })
  }

  return mpClient
}

// Lo que el servicio necesita de Mercado Pago. Se abstrae en una interfaz para
// poder simularlo en las verificaciones (verify:payments) sin llamar a la API real
export interface PaymentGateway {
  createPreference(body: PreferenceBody): Promise<PreferenceResult>
  getPayment(paymentId: string): Promise<PaymentResult>
}

const mercadoPagoGateway: PaymentGateway = {
  createPreference: (body) => new Preference(getClient()).create({ body }),
  getPayment: (paymentId) => new Payment(getClient()).get({ id: paymentId })
}

// Quién está pidiendo el pago (token opcional): una orden de usuario solo la
// puede pagar ese usuario o un admin; las de invitado (user null) las puede
// pagar cualquiera que tenga el id
export interface PaymentRequester {
  userId: string | null
  isAdmin: boolean
}

// Respuesta de POST /payments/preference
export interface PaymentPreference {
  // Id de la preferencia creada en Mercado Pago
  preferenceId: string | null
  // URL de Checkout Pro: el front redirige al comprador acá
  initPoint: string | null
  // URL de sandbox (solo sirve con credenciales de prueba TEST-...)
  sandboxInitPoint: string | null
}

// Las imágenes de los productos se guardan como /uploads/xxx.jpg: Mercado Pago
// necesita la URL absoluta para poder mostrarlas en el checkout
const absoluteUrl = (url: string): string => {
  if (/^https?:\/\//i.test(url)) return url

  return `${env.appBaseUrl}${url.startsWith("/") ? url : `/${url}`}`
}

// Ítems de la preferencia: se arman desde la foto inmutable de la orden, así el
// precio que se cobra es exactamente el que vio el comprador. El envío, cuando
// no es gratis, viaja como un ítem más (la orden ya tiene el costo calculado).
const buildPreferenceItems = (order: Iorder): PreferenceBody["items"] => {
  const items: PreferenceBody["items"] = order.items
    // Un producto bonificado (precio 0) no se le cobra a Mercado Pago
    .filter((item) => item.price > 0)
    .map((item) => ({
      id: String(item.productId),
      title: item.name,
      quantity: item.quantity,
      unit_price: roundMoney(item.price),
      currency_id: CURRENCY_ID,
      ...(item.image ? { picture_url: absoluteUrl(item.image) } : {})
    }))

  if (order.shippingCost > 0) {
    items.push({
      id: SHIPPING_ITEM_ID,
      title: "Costo de envío",
      quantity: 1,
      unit_price: roundMoney(order.shippingCost),
      currency_id: CURRENCY_ID
    })
  }

  return items
}

// POST /payments/preference: crea la preferencia de Checkout Pro de una orden
// pendiente y devuelve el link de pago
export const createPaymentPreference = async (
  orderId: string,
  options: { requester?: PaymentRequester | null; gateway?: PaymentGateway } = {}
): Promise<PaymentPreference> => {
  const { requester = null, gateway = mercadoPagoGateway } = options

  assertValidObjectId(orderId, "ID de orden inválido")

  const order = await Order.findById(orderId)

  if (!order) {
    throw AppError.notFound("Orden no encontrada")
  }

  if (order.user && requester && !requester.isAdmin && String(order.user) !== requester.userId) {
    throw AppError.forbidden("La orden no pertenece al usuario logueado")
  }

  // Solo se cobra una orden pendiente: una ya pagada, en preparación o
  // cancelada no tiene que generar otro link de pago
  if (order.status !== "pending") {
    throw AppError.conflict(
      `La orden ${order.orderNumber} no está pendiente de pago (estado actual: ${order.status})`
    )
  }

  // El link de pago solo aplica a órdenes que eligieron Mercado Pago: una orden
  // por transferencia no se cobra por Checkout Pro (quedaría pagada con un
  // método distinto al que dice la orden)
  if (order.paymentMethod !== "mercadopago") {
    throw AppError.conflict(
      `La orden ${order.orderNumber} no está configurada para pago con Mercado Pago (método elegido: ${order.paymentMethod})`
    )
  }

  if (order.total <= 0) {
    throw AppError.conflict(`La orden ${order.orderNumber} no tiene un total a cobrar`)
  }

  const body: PreferenceBody = {
    items: buildPreferenceItems(order),
    // Con este valor se encuentra la orden cuando llega el webhook del pago
    external_reference: String(order._id),
    // A dónde vuelve el comprador después de pagar (o de abandonar el checkout)
    back_urls: {
      success: `${env.frontendUrl}/checkout/success`,
      failure: `${env.frontendUrl}/checkout/failure`,
      pending: `${env.frontendUrl}/checkout/pending`
    },
    // Vuelve solo al front cuando el pago se aprueba (requiere back_urls.success)
    auto_return: "approved",
    // Mercado Pago avisa acá cada cambio de estado del pago
    notification_url: `${env.appBaseUrl}/payments/webhook`,
    statement_descriptor: STATEMENT_DESCRIPTOR,
    // El teléfono de la orden es texto libre ("+54 11 4444-5555") y Mercado Pago
    // lo pide separado en área + número: se pre-completa solo nombre y email
    payer: { name: order.buyer.name, email: order.buyer.email },
    metadata: { orderId: String(order._id), orderNumber: order.orderNumber }
  }

  let result: PreferenceResult

  try {
    result = await gateway.createPreference(body)
  } catch (error) {
    if (error instanceof AppError) throw error

    // Los errores de Mercado Pago (token inválido, ítem rechazado, etc.) quedan
    // en el log; al front se le devuelve un mensaje sin detalles internos
    console.error("❌ Error al crear la preferencia de Mercado Pago:", error)

    throw AppError.unavailable("No se pudo generar el pago en Mercado Pago, intentá de nuevo")
  }

  if (!result.init_point) {
    throw AppError.unavailable("Mercado Pago no devolvió el link de pago")
  }

  return {
    preferenceId: result.id ?? null,
    initPoint: result.init_point,
    sandboxInitPoint: result.sandbox_init_point ?? null
  }
}

// ---------------------------------------------------------------------------
// Firma del webhook
// ---------------------------------------------------------------------------

export interface WebhookSignatureInput {
  // Headers que manda Mercado Pago en cada notificación
  xSignature?: string | string[] | null
  xRequestId?: string | string[] | null
  // data.id tal como llegó (en la query y/o en el body): es el valor que se firma
  dataId?: string | string[] | null
}

// Valida la firma del webhook con el secreto de la aplicación. Si
// MP_WEBHOOK_SECRET no está configurado no se valida (solo aceptable en
// desarrollo): el estado REAL del pago se consulta igual a la API, así que una
// notificación falsa no puede marcar una orden como pagada.
export const isWebhookSignatureValid = (
  input: WebhookSignatureInput,
  secret: string | undefined = env.MP_WEBHOOK_SECRET
): boolean => {
  if (!secret) return true

  try {
    WebhookSignatureValidator.validate({
      xSignature: input.xSignature,
      xRequestId: input.xRequestId,
      dataId: input.dataId,
      secret,
      // 5 minutos: alcanza para los reintentos de Mercado Pago y corta replays viejos
      toleranceSeconds: 300
    })

    return true
  } catch (error) {
    console.warn("⚠️  Webhook de Mercado Pago rechazado:", (error as Error).message)

    return false
  }
}

// ---------------------------------------------------------------------------
// Procesamiento de la notificación (idempotente)
// ---------------------------------------------------------------------------

// Resultado de procesar una notificación de pago
export interface PaymentNotificationResult {
  // true si esta notificación se procesó y quedó registrada
  processed: boolean
  // true si el pago ya se había procesado antes (notificación repetida)
  duplicate?: boolean
  outcome?: PaymentEventOutcome
  reason?: string
}

type PaymentNotificationGateway = Pick<PaymentGateway, "getPayment">

// Camino rápido: si el pago ya se procesó como aprobado no hay nada más que
// hacer (ni hace falta consultar la API de Mercado Pago)
const isAlreadyApproved = async (paymentId: string): Promise<boolean> => {
  const event = await PaymentEvent.findOne({
    paymentId,
    status: "approved",
    outcome: { $ne: "processing" }
  })
    .select("_id")
    .lean()

  return Boolean(event)
}

// "Reclama" la notificación: el índice único de paymentId garantiza que dos
// notificaciones del mismo pago (repetidas o simultáneas) no procesen dos veces
// el mismo estado. Devuelve false si otra ya lo hizo.
const claimPaymentEvent = async (paymentId: string, status: string): Promise<boolean> => {
  // Primer aviso de este pago: el índice único decide quién gana si llegan dos juntos
  try {
    await PaymentEvent.create({ paymentId, status })

    return true
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error
  }

  // El pago ya tiene registro. Se reclama solo si:
  //  - cambió el estado (un pago pasa de "pending" a "approved" con el mismo
  //    paymentId y ese cambio sí hay que procesarlo), o
  //  - el intento anterior quedó en "processing" de un proceso que se cortó
  //    (si no, la orden quedaría pendiente para siempre aunque el cliente pagó).
  // La repetición del último estado ya procesado no matchea y no hace nada.
  const staleBefore = new Date(Date.now() - PROCESSING_STALE_MS)
  const claimed = await PaymentEvent.findOneAndUpdate(
    {
      paymentId,
      $or: [{ status: { $ne: status } }, { outcome: "processing", processedAt: { $lte: staleBefore } }]
    },
    { $set: { status, outcome: "processing", statusDetail: null, processedAt: new Date() } },
    { new: true }
  )

  return Boolean(claimed)
}

// Procesa una notificación de pago de Mercado Pago. Se puede llamar varias
// veces con el mismo paymentId: solo la primera aplica los cambios sobre la
// orden, las siguientes no hacen nada.
export const processPaymentNotification = async (
  paymentId: string,
  gateway: PaymentNotificationGateway = mercadoPagoGateway
): Promise<PaymentNotificationResult> => {
  // Sin MP_ACCESS_TOKEN no se puede consultar el estado real del pago. Con un
  // gateway inyectado (verify:payments) no hace falta la configuración real.
  if (gateway === mercadoPagoGateway && !env.mercadoPagoConfigured) {
    console.warn("⚠️  Notificación de Mercado Pago ignorada: falta MP_ACCESS_TOKEN")

    return { processed: false, reason: "mercadopago_not_configured" }
  }

  if (await isAlreadyApproved(paymentId)) {
    return { processed: false, duplicate: true, reason: "payment_already_processed" }
  }

  // El estado REAL se consulta a la API de Mercado Pago: el body del webhook
  // solo trae el id del pago, nunca se confía en lo que llega en la notificación
  const payment = await gateway.getPayment(paymentId)
  const status = payment.status ?? "unknown"
  const statusDetail = payment.status_detail ?? null
  const externalReference = payment.external_reference ? String(payment.external_reference) : null
  const amount = typeof payment.transaction_amount === "number" ? payment.transaction_amount : null

  if (!(await claimPaymentEvent(paymentId, status))) {
    return { processed: false, duplicate: true, reason: "payment_already_processed" }
  }

  try {
    let outcome: PaymentEventOutcome = "not_approved"
    let orderId: Types.ObjectId | null = null

    // Solo un pago aprobado marca la orden como pagada
    if (status === "approved") {
      const order =
        externalReference && Types.ObjectId.isValid(externalReference)
          ? await Order.findById(externalReference).select("_id status")
          : null

      if (!order) {
        outcome = "order_not_found"
      } else {
        orderId = order._id as Types.ObjectId

        if (order.status !== "pending") {
          // La orden ya no está pendiente (pagada con otro pago, o cancelada)
          outcome = "order_not_pending"
        } else {
          // Update condicional sobre status "pending": si la orden cambió de
          // estado en el medio (por ejemplo se canceló) no se pisa ese cambio
          const updated = await Order.findOneAndUpdate(
            { _id: order._id, status: "pending" },
            {
              $set: { status: "paid", paymentId },
              $push: {
                history: {
                  status: "paid",
                  date: new Date(),
                  note: `Pago aprobado en Mercado Pago (pago #${paymentId})`
                }
              }
            },
            { new: true }
          )

          outcome = updated ? "order_paid" : "order_not_pending"
        }
      }

      if (outcome === "order_paid") {
        console.log(`✅ Orden ${orderId} pagada (pago de Mercado Pago #${paymentId})`)
      }
    }

    await PaymentEvent.updateOne(
      { paymentId },
      { $set: { status, statusDetail, externalReference, amount, outcome, orderId, processedAt: new Date() } }
    )

    return { processed: true, outcome }
  } catch (error) {
    // Si algo falla después de reclamar la notificación se libera el registro
    // para que el próximo reintento de Mercado Pago pueda procesarla
    await PaymentEvent.deleteOne({ paymentId })

    throw error
  }
}
