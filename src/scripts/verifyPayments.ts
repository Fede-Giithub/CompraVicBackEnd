// Verificación del Paso 2C de la Fase 2: pagos online con Mercado Pago
// Checkout Pro (POST /payments/preference y POST /payments/webhook).
//
// Levanta la app en un puerto libre, crea una categoría, un producto y un
// usuario temporales, y verifica:
//  - los errores de POST /payments/preference (validación del body, orden
//    inexistente, orden que no está pendiente o que no es de Mercado Pago, y
//    Mercado Pago sin configurar);
//  - el armado de la preferencia: ítems desde la foto de la orden, envío como
//    ítem aparte, external_reference, back_urls, notification_url y payer;
//  - que la orden solo la pueda pagar su dueño (o un admin);
//  - la firma del webhook (HMAC calculado acá mismo, igual que Mercado Pago);
//  - el procesamiento de las notificaciones: pago pendiente, pago aprobado ->
//    orden "paid" con la entrada en el historial, notificación repetida (no
//    duplica nada), dos notificaciones simultáneas del mismo pago, un segundo
//    pago sobre una orden ya pagada y un pago de una orden inexistente;
//  - que POST /payments/webhook responda 200 al instante y que una notificación
//    que no es de un pago (merchant_order) no se procese.
//
// No se llama a la API real de Mercado Pago: se inyecta un "Mercado Pago falso"
// (por eso el flujo del pago se prueba contra el servicio y no contra el
// endpoint con un token real). Al terminar borra todo lo que creó (pagos,
// órdenes, carrito, producto, categoría y usuario).
//
// Uso:
//   npm run verify:payments

import { createHmac } from "node:crypto"
import { AddressInfo } from "node:net"
import mongoose, { Types } from "mongoose"
// OJO: config/env es el primer import para que el .env esté cargado
import env from "../config/env"
import app from "../app"
import AppError from "../errors/AppError"
import Cart from "../model/CartModel"
import Category from "../model/CategoryModel"
import Order from "../model/OrderModel"
import PaymentEvent from "../model/PaymentEventModel"
import Product from "../model/ProductModel"
import User from "../model/UserModel"
import {
  createPaymentPreference,
  isWebhookSignatureValid,
  PaymentGateway,
  processPaymentNotification
} from "../services/paymentService"

const SUFFIX = Date.now()
const PASSWORD = "verify1234"

interface ApiResult {
  status: number
  // El body varía según el endpoint: se inspecciona en cada verificación
  body: any
}

const assert = (condition: unknown, message: string): void => {
  if (!condition) {
    throw new Error(`❌ ${message}`)
  }

  console.log(`✅ ${message}`)
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// Regla de envío esperada, escrita acá de forma independiente para no comparar
// la implementación contra sí misma
const expectedShipping = (subtotal: number): number => {
  const freeShipping = env.FREE_SHIPPING_THRESHOLD > 0 && subtotal >= env.FREE_SHIPPING_THRESHOLD

  return freeShipping ? 0 : env.SHIPPING_FLAT_COST
}

// Datos del comprador y dirección que se reutilizan en todas las órdenes
const buyer = {
  name: "Comprador Verificación",
  email: "Comprador.Verify@Test.com",
  phone: "+54 11 4444-5555"
}

const shippingAddress = {
  street: "Av. Siempre Viva",
  number: 742,
  apartment: "",
  postalCode: "1900",
  city: "La Plata",
  province: "Buenos Aires"
}

// ---- "Mercado Pago falso" ----
// Reemplaza a la API real: la preferencia devuelve un id fijo y cada pago se
// responde con lo que el script cargue en este mapa
interface FakePayment {
  status: string
  status_detail?: string
  external_reference?: string
  transaction_amount?: number
}

const fakePayments = new Map<string, FakePayment>()
let lastPreferenceBody: any = null

type FakePreferenceResponse = Awaited<ReturnType<PaymentGateway["createPreference"]>>
type FakePaymentResponse = Awaited<ReturnType<PaymentGateway["getPayment"]>>

const fakeGateway: PaymentGateway = {
  createPreference: async (body) => {
    lastPreferenceBody = body

    const preferenceId = `pref-verify-${SUFFIX}`

    return {
      id: preferenceId,
      init_point: `https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=${preferenceId}`,
      sandbox_init_point: `https://sandbox.mercadopago.com.ar/checkout/v1/redirect?pref_id=${preferenceId}`
    } as unknown as FakePreferenceResponse
  },
  getPayment: async (paymentId) => {
    const payment = fakePayments.get(paymentId)

    if (!payment) {
      throw new Error(`El pago ${paymentId} no existe en el Mercado Pago falso`)
    }

    return { id: paymentId, ...payment } as unknown as FakePaymentResponse
  }
}

const main = async (): Promise<void> => {
  await mongoose.connect(env.URI_DB)

  const server = app.listen(0)
  await new Promise<void>((resolve) => server.once("listening", () => resolve()))

  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  const guestSession = `payments-verify-${SUFFIX}-guest`
  const email = `verify-payments-${SUFFIX}@test.com`

  let categoryId: Types.ObjectId | undefined
  let testUserId: Types.ObjectId | undefined

  const productIds: Types.ObjectId[] = []
  const orderNumbers: string[] = []
  const paymentIds: string[] = []

  const api = async (
    method: string,
    path: string,
    options: { token?: string; sessionId?: string; body?: unknown } = {}
  ): Promise<ApiResult> => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.sessionId ? { "x-session-id": options.sessionId } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    })

    const text = await response.text()

    return { status: response.status, body: text ? JSON.parse(text) : null }
  }

  // Estado actual de una orden, leído directo de la base
  const orderInDb = (orderId: string) => Order.findById(orderId).lean()

  try {
    // ---- categoría, producto y usuario temporales ----
    const category = await Category.create({
      name: `Verify Payments ${SUFFIX}`,
      slug: `verify-payments-${SUFFIX}`
    })

    categoryId = category._id

    const product = await Product.create({
      name: `Payments Verify ${SUFFIX}`,
      slug: `payments-verify-${SUFFIX}`,
      description: "Producto temporal para verificar los pagos online",
      stock: 5,
      category: category._id,
      price: 1000,
      images: [{ url: "/uploads/payments-verify-1.jpg", alt: "Principal", order: 1 }]
    })

    productIds.push(product._id)

    const productIdStr = String(product._id)

    // ---- órdenes de prueba ----
    // 1) invitado, por transferencia: no se puede pagar con Mercado Pago
    await api("POST", "/cart/items", {
      sessionId: guestSession,
      body: { productId: productIdStr, quantity: 1 }
    })

    let res = await api("POST", "/orders", {
      sessionId: guestSession,
      body: { buyer, shippingAddress, paymentMethod: "transfer" }
    })

    const transferOrder = res.body?.data

    orderNumbers.push(transferOrder.orderNumber)

    assert(
      res.status === 201 && transferOrder.status === "pending",
      `Orden de invitado por transferencia creada (${transferOrder.orderNumber})`
    )

    // 2) invitado, con Mercado Pago: es la orden que se paga en la verificación
    await api("POST", "/cart/items", {
      sessionId: guestSession,
      body: { productId: productIdStr, quantity: 1 }
    })

    res = await api("POST", "/orders", {
      sessionId: guestSession,
      body: { buyer, shippingAddress, paymentMethod: "mercadopago" }
    })

    const mpOrder = res.body?.data

    orderNumbers.push(mpOrder.orderNumber)

    assert(
      res.status === 201 && mpOrder.paymentMethod === "mercadopago" && mpOrder.status === "pending",
      `Orden de invitado con Mercado Pago creada (${mpOrder.orderNumber})`
    )

    // 3) usuario logueado, con Mercado Pago: se usa para los permisos y para las
    //    dos notificaciones simultáneas
    const registered = await api("POST", "/auth/register", { body: { email, password: PASSWORD } })

    assert(registered.status === 201, `POST /auth/register (${email}) responde 201`)

    const login = await api("POST", "/auth/login", { body: { email, password: PASSWORD } })
    const token: string = login.body?.token

    assert(Boolean(token), "Login del usuario de prueba")

    const testUser = await User.findOne({ email }).select("_id").lean()

    if (!testUser) {
      throw new Error("No se encontró el usuario de prueba recién registrado")
    }

    testUserId = testUser._id

    await api("POST", "/cart/items", { token, body: { productId: productIdStr, quantity: 1 } })

    res = await api("POST", "/orders", {
      token,
      body: { buyer, shippingAddress, paymentMethod: "mercadopago" }
    })

    const userOrder = res.body?.data

    orderNumbers.push(userOrder.orderNumber)

    assert(
      res.status === 201 && userOrder.user === String(testUser._id) && userOrder.status === "pending",
      `Orden del usuario con Mercado Pago creada (${userOrder.orderNumber})`
    )
    // ---- POST /payments/preference: validaciones ----
    res = await api("POST", "/payments/preference", { body: {} })

    assert(
      res.status === 400,
      `POST /payments/preference sin orderId responde 400 (dio ${res.status})`
    )

    res = await api("POST", "/payments/preference", { body: { orderId: "123" } })

    assert(
      res.status === 400,
      `POST /payments/preference con un orderId inválido responde 400 (dio ${res.status})`
    )

    res = await api("POST", "/payments/preference", {
      body: { orderId: new Types.ObjectId().toString() }
    })

    assert(
      res.status === 404,
      `POST /payments/preference de una orden inexistente responde 404 (dio ${res.status})`
    )

    res = await api("POST", "/payments/preference", { body: { orderId: transferOrder._id } })

    assert(
      res.status === 409 && res.body.error.includes("Mercado Pago"),
      `POST /payments/preference de una orden por transferencia responde 409 (dio ${res.status})`
    )

    if (env.mercadoPagoConfigured) {
      console.log(
        "ℹ️  MP_ACCESS_TOKEN está configurado: no se prueba el 503 para no crear una preferencia real"
      )
    } else {
      res = await api("POST", "/payments/preference", { body: { orderId: mpOrder._id } })

      assert(
        res.status === 503,
        `POST /payments/preference sin MP_ACCESS_TOKEN responde 503 (dio ${res.status})`
      )
    }

    // ---- armado de la preferencia (con el Mercado Pago falso) ----
    const preference = await createPaymentPreference(String(mpOrder._id), { gateway: fakeGateway })

    assert(
      preference.preferenceId === `pref-verify-${SUFFIX}` &&
        (preference.initPoint ?? "").startsWith("https://www.mercadopago.com.ar/checkout/v1/redirect"),
      "createPaymentPreference devuelve el id y el link de pago (initPoint) de la preferencia"
    )

    const preferenceBody = lastPreferenceBody
    const shipping = expectedShipping(mpOrder.subtotal)

    assert(
      preferenceBody.external_reference === String(mpOrder._id) &&
        preferenceBody.metadata.orderId === String(mpOrder._id),
      "La preferencia lleva el id de la orden como external_reference y en los metadatos"
    )

    assert(
      preferenceBody.items.length === (shipping > 0 ? 2 : 1) &&
        preferenceBody.items[0].id === productIdStr &&
        preferenceBody.items[0].title === product.name &&
        preferenceBody.items[0].quantity === 1 &&
        preferenceBody.items[0].unit_price === 1000 &&
        preferenceBody.items[0].currency_id === "ARS",
      "El ítem del producto se arma con el snapshot de la orden (nombre, precio 1000, cantidad y moneda ARS)"
    )

    assert(
      preferenceBody.items[0].picture_url === `${env.appBaseUrl}/uploads/payments-verify-1.jpg`,
      "La imagen del ítem viaja como URL absoluta (la orden guarda /uploads/...)"
    )

    if (shipping > 0) {
      assert(
        preferenceBody.items[1].id === "envio" &&
          preferenceBody.items[1].title === "Costo de envío" &&
          preferenceBody.items[1].unit_price === shipping &&
          preferenceBody.items[1].quantity === 1,
        `El envío (${shipping}) viaja como un ítem más de la preferencia`
      )
    }

    assert(
      preferenceBody.notification_url === `${env.appBaseUrl}/payments/webhook`,
      "notification_url apunta al webhook de este backend"
    )

    assert(
      preferenceBody.back_urls.success === `${env.frontendUrl}/checkout/success` &&
        preferenceBody.back_urls.failure === `${env.frontendUrl}/checkout/failure` &&
        preferenceBody.back_urls.pending === `${env.frontendUrl}/checkout/pending` &&
        preferenceBody.auto_return === "approved",
      "back_urls y auto_return devuelven al comprador al front cuando el pago termina"
    )

    assert(
      preferenceBody.payer.email === "comprador.verify@test.com" &&
        preferenceBody.payer.name === buyer.name &&
        preferenceBody.statement_descriptor === "COMPRAVIC",
      "La preferencia pre-completa el email y el nombre del comprador"
    )

    // ---- permisos: la orden de un usuario solo la paga ese usuario (o un admin) ----
    const otherUserId = new Types.ObjectId().toString()
    let blockedStatus: number | null = null

    try {
      await createPaymentPreference(String(userOrder._id), {
        requester: { userId: otherUserId, isAdmin: false },
        gateway: fakeGateway
      })
    } catch (error) {
      blockedStatus = error instanceof AppError ? error.statusCode : null
    }

    assert(
      blockedStatus === 403,
      "Un usuario no puede pedir el link de pago de una orden ajena (403)"
    )

    const asAdmin = await createPaymentPreference(String(userOrder._id), {
      requester: { userId: otherUserId, isAdmin: true },
      gateway: fakeGateway
    })

    assert(
      Boolean(asAdmin.initPoint),
      "Un admin sí puede generar el link de pago de cualquier orden"
    )

    const asOwner = await createPaymentPreference(String(userOrder._id), {
      requester: { userId: String(testUser._id), isAdmin: false },
      gateway: fakeGateway
    })

    assert(Boolean(asOwner.initPoint), "El dueño de la orden puede generar su link de pago")
    // ---- firma del webhook ----
    // Mercado Pago firma con HMAC-SHA256 el manifiesto "id:<data.id>;request-id:<x-request-id>;ts:<ts>;"
    const secret = "secreto-de-prueba"
    const ts = Math.floor(Date.now() / 1000)
    const requestId = `req-verify-${SUFFIX}`
    const signedDataId = `verify-pay-signed-${SUFFIX}`
    const manifest = `id:${signedDataId};request-id:${requestId};ts:${ts};`
    const hash = createHmac("sha256", secret).update(manifest).digest("hex")

    assert(
      isWebhookSignatureValid(
        { xSignature: `ts=${ts},v1=${hash}`, xRequestId: requestId, dataId: signedDataId },
        secret
      ),
      "La firma HMAC que manda Mercado Pago en x-signature se acepta"
    )

    assert(
      !isWebhookSignatureValid(
        { xSignature: `ts=${ts},v1=${hash}`, xRequestId: requestId, dataId: `${signedDataId}-otro` },
        secret
      ),
      "Si el data.id no coincide con el firmado, la notificación se rechaza"
    )

    assert(
      !isWebhookSignatureValid(
        { xSignature: "", xRequestId: requestId, dataId: signedDataId },
        secret
      ),
      "Una notificación sin header x-signature se rechaza cuando hay secreto configurado"
    )

    assert(
      isWebhookSignatureValid({}, ""),
      "Sin MP_WEBHOOK_SECRET no se exige firma (solo desarrollo: el pago se consulta igual a la API)"
    )

    // ---- notificación de un pago pendiente ----
    const pendingPaymentId = `verify-pay-pending-${SUFFIX}`
    paymentIds.push(pendingPaymentId)

    fakePayments.set(pendingPaymentId, {
      status: "pending",
      status_detail: "pending_contingency",
      external_reference: String(mpOrder._id),
      transaction_amount: mpOrder.total
    })

    let notification = await processPaymentNotification(pendingPaymentId, fakeGateway)

    assert(
      notification.processed && notification.outcome === "not_approved",
      "Un pago pendiente se registra pero no cambia la orden"
    )

    let orderState = await orderInDb(String(mpOrder._id))

    assert(
      orderState?.status === "pending" && orderState.history.length === 1,
      "La orden sigue en pending y el historial no suma entradas"
    )

    notification = await processPaymentNotification(pendingPaymentId, fakeGateway)

    assert(
      !notification.processed && notification.duplicate === true,
      "Repetir la notificación del pago pendiente no hace nada (idempotente)"
    )

    // ---- el mismo pago pasa a aprobado ----
    fakePayments.set(pendingPaymentId, {
      status: "approved",
      status_detail: "accredited",
      external_reference: String(mpOrder._id),
      transaction_amount: mpOrder.total
    })

    notification = await processPaymentNotification(pendingPaymentId, fakeGateway)

    assert(
      notification.processed && notification.outcome === "order_paid",
      "Cuando el mismo pago pasa a approved, la orden se marca como pagada"
    )

    const paidOrder = await orderInDb(String(mpOrder._id))

    assert(
      paidOrder !== null &&
        paidOrder.status === "paid" &&
        paidOrder.paymentId === pendingPaymentId &&
        paidOrder.history.length === 2 &&
        paidOrder.history[1].status === "paid" &&
        (paidOrder.history[1].note ?? "").includes(pendingPaymentId),
      "La orden queda paid, con el paymentId y la entrada del historial con la nota del pago"
    )

    // ---- la notificación repetida del pago aprobado no duplica nada ----
    notification = await processPaymentNotification(pendingPaymentId, fakeGateway)

    const stillPaidOrder = await orderInDb(String(mpOrder._id))

    assert(
      !notification.processed && notification.duplicate === true && stillPaidOrder?.history.length === 2,
      "La notificación repetida del pago aprobado no se procesa dos veces"
    )

    assert(
      (await PaymentEvent.countDocuments({ paymentId: pendingPaymentId })) === 1,
      "Queda un único registro del pago procesado"
    )
    // ---- un segundo pago aprobado sobre una orden ya pagada ----
    const secondPaymentId = `verify-pay-second-${SUFFIX}`
    paymentIds.push(secondPaymentId)

    fakePayments.set(secondPaymentId, {
      status: "approved",
      external_reference: String(mpOrder._id),
      transaction_amount: mpOrder.total
    })

    notification = await processPaymentNotification(secondPaymentId, fakeGateway)

    assert(
      notification.processed && notification.outcome === "order_not_pending",
      "Un segundo pago aprobado de una orden ya pagada se registra pero no la modifica"
    )

    const doublePaidOrder = await orderInDb(String(mpOrder._id))

    assert(
      doublePaidOrder?.paymentId === pendingPaymentId && doublePaidOrder?.history.length === 2,
      "La orden conserva el primer pago y el historial no cambia"
    )

    // ---- pago aprobado con una orden que no existe ----
    const orphanPaymentId = `verify-pay-orphan-${SUFFIX}`
    paymentIds.push(orphanPaymentId)

    fakePayments.set(orphanPaymentId, {
      status: "approved",
      external_reference: new Types.ObjectId().toString(),
      transaction_amount: 100
    })

    notification = await processPaymentNotification(orphanPaymentId, fakeGateway)

    assert(
      notification.processed && notification.outcome === "order_not_found",
      "Un pago aprobado con un external_reference inexistente se registra como order_not_found"
    )

    // ---- dos notificaciones simultáneas del mismo pago ----
    const racePaymentId = `verify-pay-race-${SUFFIX}`
    paymentIds.push(racePaymentId)

    fakePayments.set(racePaymentId, {
      status: "approved",
      external_reference: String(userOrder._id),
      transaction_amount: userOrder.total
    })

    const race = await Promise.all([
      processPaymentNotification(racePaymentId, fakeGateway),
      processPaymentNotification(racePaymentId, fakeGateway)
    ])

    const paidRuns = race.filter((result) => result.outcome === "order_paid").length
    const racedOrder = await orderInDb(String(userOrder._id))

    assert(
      paidRuns === 1 && race.some((result) => result.duplicate === true),
      "Dos notificaciones simultáneas del mismo pago: solo una paga la orden"
    )

    assert(
      racedOrder?.status === "paid" && racedOrder.history.length === 2,
      "La orden se paga una sola vez (una única entrada nueva en el historial)"
    )

    assert(
      (await PaymentEvent.countDocuments({ paymentId: racePaymentId })) === 1,
      "Queda un único registro del pago que llegó dos veces"
    )

    // ---- POST /payments/webhook ----
    const httpPaymentId = `verify-pay-http-${SUFFIX}`
    const httpPaymentId2 = `verify-pay-http2-${SUFFIX}`
    const merchantOrderId = `verify-mo-${SUFFIX}`

    paymentIds.push(httpPaymentId, httpPaymentId2, merchantOrderId)

    res = await api("POST", "/payments/webhook", {
      body: { type: "payment", action: "payment.created", data: { id: httpPaymentId } }
    })

    assert(
      res.status === 200 && res.body.received === true,
      `POST /payments/webhook responde 200 al instante (dio ${res.status})`
    )

    res = await api("POST", `/payments/webhook?type=payment&data.id=${httpPaymentId2}`)

    assert(
      res.status === 200,
      `El webhook también acepta la notificación por query string (dio ${res.status})`
    )

    // El endpoint usa el gateway real: sin MP_ACCESS_TOKEN la notificación se
    // ignora y con token solo se loguea el error de un pago que no existe
    await sleep(500)

    res = await api("POST", "/payments/webhook", {
      body: { type: "merchant_order", action: "merchant_order.created", data: { id: merchantOrderId } }
    })

    await sleep(500)

    assert(
      res.status === 200 && (await PaymentEvent.countDocuments({ paymentId: merchantOrderId })) === 0,
      "Una notificación que no es de un pago (merchant_order) se responde 200 pero no se procesa"
    )

    console.log("\n🎉 Paso 2C verificado: pagos online con Mercado Pago OK")
  } finally {
    // ---- limpieza: se borra todo lo que creó el script ----
    if (paymentIds.length > 0) {
      await PaymentEvent.deleteMany({ paymentId: { $in: paymentIds } })
    }

    if (orderNumbers.length > 0) {
      await Order.deleteMany({ orderNumber: { $in: orderNumbers } })
    }

    await Cart.deleteMany({ sessionId: guestSession })

    if (testUserId) {
      await Cart.deleteMany({ user: testUserId })
    }

    if (productIds.length > 0) {
      // Los carritos de usuarios reales podrían haber quedado apuntando a estos productos
      await Cart.updateMany({}, { $pull: { items: { product: { $in: productIds } } } })
      await Product.deleteMany({ _id: { $in: productIds } })
    }

    await User.deleteMany({ email })

    if (categoryId) {
      await Category.deleteOne({ _id: categoryId })
    }

    server.close()
    await mongoose.disconnect()
  }
}

main().catch((error) => {
  console.error("\n💥 Falló la verificación:", error instanceof Error ? error.message : error)
  process.exit(1)
})
