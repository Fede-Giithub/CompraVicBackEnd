// Verificación end-to-end del Paso 2B de la Fase 2: órdenes de compra.
//
// Levanta la app en un puerto libre, crea una categoría, dos productos
// temporales y un usuario, y prueba por HTTP el flujo completo de las órdenes:
// creación desde el carrito de invitado y de usuario, snapshot de ítems, costo
// de envío, descuento atómico de stock, rollback cuando un producto falla,
// listado de "mis órdenes", permisos del detalle, listado del panel y cambio de
// estado con reintegro de stock al cancelar. Al terminar borra todo lo que creó
// (órdenes, carritos, productos, categoría y usuario).
//
// Uso:
//   npm run verify:orders

import { AddressInfo } from "node:net"
import mongoose, { Types } from "mongoose"
// OJO: config/env es el primer import para que el .env esté cargado
import env from "../config/env"
import app from "../app"
import Cart from "../model/CartModel"
import Category from "../model/CategoryModel"
import Order from "../model/OrderModel"
import Product from "../model/ProductModel"
import User from "../model/UserModel"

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

const main = async (): Promise<void> => {
  await mongoose.connect(env.URI_DB)

  const server = app.listen(0)
  await new Promise<void>((resolve) => server.once("listening", () => resolve()))

  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  const guestSession = `orders-verify-${SUFFIX}-guest`
  const email = `verify-orders-${SUFFIX}@test.com`

  let categoryId: Types.ObjectId | undefined
  let orderUserId: Types.ObjectId | undefined
  const productIds: Types.ObjectId[] = []
  const orderNumbers: string[] = []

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

  // Stock actual de un producto, leído directo de la base
  const stockOf = async (productId: Types.ObjectId): Promise<number> => {
    const product = await Product.findById(productId).select("stock").lean()

    return product?.stock ?? -1
  }

  try {
    // ---- categoría y productos temporales ----
    // A: precio 1000 con oferta 800 -> precio final 800, stock 5, dos imágenes
    //    (la principal es la de menor "order": la segunda del array)
    // B: precio 500 sin oferta, stock 3
    const category = await Category.create({
      name: `Verify Orders ${SUFFIX}`,
      slug: `verify-orders-${SUFFIX}`
    })

    categoryId = category._id

    const productA = await Product.create({
      name: `Orders Verify A ${SUFFIX}`,
      slug: `orders-verify-a-${SUFFIX}`,
      description: "Producto temporal para verificar las órdenes",
      stock: 5,
      category: category._id,
      price: 1000,
      discountPrice: 800,
      images: [
        { url: "/uploads/orders-verify-a-2.jpg", alt: "Secundaria", order: 2 },
        { url: "/uploads/orders-verify-a-1.jpg", alt: "Principal", order: 1 }
      ]
    })

    const productB = await Product.create({
      name: `Orders Verify B ${SUFFIX}`,
      slug: `orders-verify-b-${SUFFIX}`,
      description: "Producto temporal para verificar las órdenes",
      stock: 3,
      category: category._id,
      price: 500
    })

    productIds.push(productA._id, productB._id)

    const idA = String(productA._id)
    const idB = String(productB._id)
    const mainImageA = "/uploads/orders-verify-a-1.jpg"

    // ---- validaciones de la creación ----
    const validBody = { buyer, shippingAddress, paymentMethod: "transfer" }

    let res = await api("POST", "/orders", { body: validBody })

    assert(
      res.status === 400,
      `POST /orders sin token ni x-session-id responde 400 (dio ${res.status})`
    )

    res = await api("POST", "/orders", { sessionId: guestSession, body: validBody })

    assert(
      res.status === 400,
      `POST /orders con el carrito vacío responde 400 (dio ${res.status})`
    )

    res = await api("POST", "/orders", {
      sessionId: guestSession,
      body: { buyer, shippingAddress, paymentMethod: "efectivo" }
    })

    assert(
      res.status === 400,
      `POST /orders con un método de pago inválido responde 400 (dio ${res.status})`
    )

    res = await api("POST", "/orders", {
      sessionId: guestSession,
      body: { buyer: { name: "X", email: "no-es-mail", phone: "1" }, shippingAddress }
    })

    assert(
      res.status === 400,
      `POST /orders con datos del comprador inválidos responde 400 (dio ${res.status})`
    )

    // ---- orden de invitado (x-session-id) ----
    res = await api("POST", "/cart/items", {
      sessionId: guestSession,
      body: { productId: idA, quantity: 2 }
    })
    res = await api("POST", "/cart/items", {
      sessionId: guestSession,
      body: { productId: idB, quantity: 1 }
    })

    assert(
      res.status === 200 && res.body.data.subtotal === 2100,
      "Carrito de invitado listo para comprar (2 x 800 + 1 x 500 = 2100)"
    )

    res = await api("POST", "/orders", { sessionId: guestSession, body: validBody })

    const guestOrder = res.body?.data

    assert(res.status === 201, `POST /orders de invitado responde 201 (dio ${res.status})`)

    assert(
      /^ORD-\d{4}-\d{4,}$/.test(guestOrder.orderNumber),
      `La orden tiene número legible y único (${guestOrder.orderNumber})`
    )

    orderNumbers.push(guestOrder.orderNumber)

    assert(
      guestOrder.status === "pending" &&
        guestOrder.paymentMethod === "transfer" &&
        guestOrder.paymentId === null &&
        guestOrder.user === null,
      "La orden nace en estado pending, sin usuario (invitado) y con el método de pago elegido"
    )

    assert(
      guestOrder.buyer.email === "comprador.verify@test.com" &&
        guestOrder.buyer.name === buyer.name &&
        guestOrder.shippingAddress.street === shippingAddress.street &&
        guestOrder.shippingAddress.number === "742" &&
        guestOrder.shippingAddress.apartment === null,
      "El comprador y la dirección se guardan normalizados (email en minúsculas, número como texto)"
    )

    assert(
      guestOrder.items.length === 2 &&
        guestOrder.items[0].productId === idA &&
        guestOrder.items[0].name === productA.name &&
        guestOrder.items[0].price === 800 &&
        guestOrder.items[0].quantity === 2 &&
        guestOrder.items[0].image === mainImageA &&
        guestOrder.items[1].productId === idB &&
        guestOrder.items[1].price === 500 &&
        guestOrder.items[1].quantity === 1 &&
        guestOrder.items[1].image === null,
      "Los ítems guardan el snapshot: precio final (800), cantidad y la imagen principal (menor order)"
    )

    assert(
      guestOrder.subtotal === 2100 &&
        guestOrder.shippingCost === expectedShipping(2100) &&
        guestOrder.total === 2100 + expectedShipping(2100),
      `Subtotal, envío (${expectedShipping(2100)}) y total (${2100 + expectedShipping(2100)}) calculados`
    )

    assert(
      guestOrder.history.length === 1 &&
        guestOrder.history[0].status === "pending" &&
        Boolean(guestOrder.history[0].date),
      "El historial arranca con la entrada de creación en pending"
    )

    assert(
      (await stockOf(productA._id)) === 3 && (await stockOf(productB._id)) === 2,
      "Al crear la orden se descuenta el stock (A: 5 -> 3, B: 3 -> 2)"
    )

    res = await api("GET", "/cart", { sessionId: guestSession })

    assert(
      res.body.data.items.length === 0 && res.body.data.subtotal === 0,
      "El carrito del invitado queda vacío después de la compra"
    )

    res = await api("POST", "/orders", { sessionId: guestSession, body: validBody })

    assert(
      res.status === 400,
      `Un segundo POST /orders con el carrito ya vacío responde 400 (dio ${res.status})`
    )

    // ---- usuario de prueba (registro y login por HTTP, como lo haría el front) ----
    const registered = await api("POST", "/auth/register", { body: { email, password: PASSWORD } })

    assert(registered.status === 201, `POST /auth/register (${email}) responde 201`)

    const login = await api("POST", "/auth/login", { body: { email, password: PASSWORD } })

    assert(Boolean(login.body?.token), "Login del usuario de prueba")

    const token: string = login.body.token

    // El login devuelve solo el token: el id del usuario se busca en la base
    const testUser = await User.findOne({ email }).select("_id").lean()

    if (!testUser) {
      throw new Error("No se encontró el usuario de prueba recién registrado")
    }

    const userId = String(testUser._id)

    orderUserId = testUser._id

    // ---- stock insuficiente al confirmar: no se crea la orden ----
    // El carrito acepta 2 unidades de A (stock 3) y después el stock baja a 1
    await api("POST", "/cart/items", { token, body: { productId: idA, quantity: 2 } })
    await Product.updateOne({ _id: productA._id }, { stock: 1 })

    res = await api("POST", "/orders", { token, body: validBody })

    assert(
      res.status === 409,
      `POST /orders sin stock suficiente responde 409 (dio ${res.status})`
    )
    assert(
      res.body.error.includes("Stock insuficiente") && res.body.error.includes(productA.name),
      "El error de stock nombra el producto que no alcanza"
    )
    assert(
      (await Order.countDocuments({ user: testUser._id })) === 0,
      "No se crea ninguna orden cuando falta stock"
    )
    assert(
      (await stockOf(productA._id)) === 1,
      "El stock no se toca cuando la validación previa falla"
    )

    res = await api("GET", "/cart", { token })

    assert(
      res.body.data.items.length === 1 && res.body.data.items[0].quantity === 2,
      "El carrito queda intacto cuando la orden no se puede crear"
    )

    // ---- un segundo producto se queda sin stock antes de confirmar ----
    // Se repone el stock de A y se agrega B; después B queda sin stock: la orden
    // no se crea y el stock de A (que sí tenía unidades) no se descuenta
    await Product.updateOne({ _id: productA._id }, { stock: 3 })
    await api("PATCH", `/cart/items/${idA}`, { token, body: { quantity: 1 } })
    await api("POST", "/cart/items", { token, body: { productId: idB, quantity: 1 } })
    await Product.updateOne({ _id: productB._id }, { stock: 0 })

    res = await api("POST", "/orders", { token, body: validBody })

    assert(
      res.status === 409,
      `POST /orders con un producto que se quedó sin stock responde 409 (dio ${res.status})`
    )
    assert(
      res.body.error.includes(productB.name),
      "El error nombra al producto que se quedó sin stock"
    )
    assert(
      (await stockOf(productA._id)) === 3 && (await stockOf(productB._id)) === 0,
      "Si un ítem no se puede descontar, el stock del resto queda como estaba (A sigue en 3)"
    )
    assert(
      (await Order.countDocuments({ user: testUser._id })) === 0,
      "No queda una orden a medio crear cuando el descuento de stock falla"
    )

    res = await api("GET", "/cart", { token })

    assert(
      res.body.data.items.length === 2,
      "El carrito conserva sus ítems cuando la orden falla por stock"
    )

    // ---- orden del usuario logueado ----
    // Se saca B del carrito (sigue sin stock) y queda A x1 (stock 3 -> 2)
    await Product.updateOne({ _id: productB._id }, { stock: 2 })
    await api("DELETE", `/cart/items/${idB}`, { token })

    res = await api("POST", "/orders", {
      token,
      body: {
        buyer,
        shippingAddress,
        paymentMethod: "mercadopago",
        paymentId: "MP-VERIFY-123"
      }
    })

    const userOrder = res.body?.data

    assert(res.status === 201, `POST /orders con token responde 201 (dio ${res.status})`)

    orderNumbers.push(userOrder.orderNumber)

    assert(
      userOrder.user === userId &&
        userOrder.paymentMethod === "mercadopago" &&
        userOrder.paymentId === "MP-VERIFY-123" &&
        userOrder.items.length === 1 &&
        userOrder.items[0].productId === idA &&
        userOrder.items[0].quantity === 1,
      "La orden del usuario queda asociada a su cuenta con el paymentId recibido"
    )

    assert(
      userOrder.subtotal === 800 &&
        userOrder.shippingCost === expectedShipping(800) &&
        userOrder.total === 800 + expectedShipping(800),
      `La orden del usuario calcula envío (${expectedShipping(800)}) y total (${800 + expectedShipping(800)})`
    )

    assert(
      (await stockOf(productA._id)) === 2,
      "El stock de A baja una unidad más con la orden del usuario (3 -> 2)"
    )

    assert(
      userOrder.orderNumber !== guestOrder.orderNumber,
      "Dos órdenes seguidas reciben números distintos"
    )

    // ---- GET /orders/my ----
    res = await api("GET", "/orders/my")

    assert(res.status === 401, `GET /orders/my sin token responde 401 (dio ${res.status})`)

    res = await api("GET", "/orders/my", { token })

    assert(
      res.status === 200 &&
        res.body.data.length === 1 &&
        res.body.data[0].orderNumber === userOrder.orderNumber &&
        res.body.meta.total === 1 &&
        res.body.meta.page === 1 &&
        res.body.meta.pages === 1,
      "GET /orders/my devuelve solo la orden del usuario logueado con su paginación"
    )
    assert(
      res.body.data[0]._id === userOrder._id,
      "La orden de invitado no aparece en las órdenes del usuario"
    )

    res = await api("GET", "/orders/my?page=2", { token })

    assert(
      res.status === 200 && res.body.data.length === 0 && res.body.meta.total === 1,
      "GET /orders/my?page=2 responde vacío pero mantiene el total"
    )

    res = await api("GET", "/orders/my?limit=0", { token })

    assert(
      res.status === 400,
      `GET /orders/my con limit fuera de rango responde 400 (dio ${res.status})`
    )

    // ---- GET /orders/:id (detalle) ----
    res = await api("GET", `/orders/${userOrder._id}`)

    assert(res.status === 401, `GET /orders/:id sin token responde 401 (dio ${res.status})`)

    res = await api("GET", "/orders/123", { token })

    assert(res.status === 400, `GET /orders/:id con id inválido responde 400 (dio ${res.status})`)

    res = await api("GET", `/orders/${new Types.ObjectId().toString()}`, { token })

    assert(
      res.status === 404,
      `GET /orders/:id de una orden inexistente responde 404 (dio ${res.status})`
    )

    res = await api("GET", `/orders/${userOrder._id}`, { token })

    assert(
      res.status === 200 &&
        res.body.data.orderNumber === userOrder.orderNumber &&
        res.body.data.items.length === 1 &&
        res.body.data.history.length === 1,
      "GET /orders/:id devuelve el detalle completo al dueño de la orden"
    )

    res = await api("GET", `/orders/${guestOrder._id}`, { token })

    assert(
      res.status === 403,
      `GET /orders/:id de una orden ajena responde 403 (dio ${res.status})`
    )

    // ---- permisos de admin ----
    res = await api("GET", "/orders", { token })

    assert(
      res.status === 403,
      `GET /orders con un usuario común responde 403 (dio ${res.status})`
    )

    res = await api("PATCH", `/orders/${guestOrder._id}/status`, {
      token,
      body: { status: "cancelled" }
    })

    assert(
      res.status === 403,
      `PATCH /orders/:id/status con un usuario común responde 403 (dio ${res.status})`
    )

    // El rol se lee de la base en cada request: alcanza con promover al usuario
    await User.updateOne({ _id: testUser._id }, { role: "admin" })

    res = await api("GET", `/orders/${guestOrder._id}`, { token })

    assert(
      res.status === 200 && res.body.data.orderNumber === guestOrder.orderNumber,
      "Un admin puede ver el detalle de una orden de invitado"
    )

    res = await api("GET", "/orders", { token })

    const listedNumbers: string[] = (res.body?.data ?? []).map((order: any) => order.orderNumber)

    assert(
      res.status === 200 &&
        listedNumbers.includes(guestOrder.orderNumber) &&
        listedNumbers.includes(userOrder.orderNumber) &&
        res.body.meta.total >= 2 &&
        res.body.meta.pages >= 1,
      `GET /orders (admin) lista las órdenes nuevas junto al resto (total ${res.body?.meta?.total})`
    )

    res = await api("GET", "/orders?status=pending", { token })

    const pendingNumbers: string[] = (res.body?.data ?? []).map((order: any) => order.orderNumber)

    assert(
      res.status === 200 &&
        pendingNumbers.includes(guestOrder.orderNumber) &&
        pendingNumbers.includes(userOrder.orderNumber) &&
        res.body.data.every((order: any) => order.status === "pending"),
      "GET /orders?status=pending filtra por estado"
    )

    res = await api("GET", "/orders?status=entregado", { token })

    assert(
      res.status === 400,
      `GET /orders con un estado inexistente responde 400 (dio ${res.status})`
    )

    // ---- cancelar una orden: se reintegra el stock ----
    res = await api("PATCH", `/orders/${guestOrder._id}/status`, {
      token,
      body: { status: "cancelled", note: "El cliente se arrepintió" }
    })

    assert(
      res.status === 200 &&
        res.body.data.status === "cancelled" &&
        res.body.data.history.length === 2 &&
        res.body.data.history[1].status === "cancelled" &&
        res.body.data.history[1].note === "El cliente se arrepintió",
      "PATCH /orders/:id/status cancela la orden y registra la nota en el historial"
    )

    assert(
      (await stockOf(productA._id)) === 4 && (await stockOf(productB._id)) === 3,
      "Al cancelar se reintegra el stock de los ítems (A: 2 -> 4, B: 2 -> 3)"
    )

    res = await api("PATCH", `/orders/${guestOrder._id}/status`, {
      token,
      body: { status: "paid" }
    })

    assert(
      res.status === 409,
      `Una orden cancelada no puede volver a cambiar de estado (dio ${res.status})`
    )
    assert(
      (await stockOf(productA._id)) === 4 && (await stockOf(productB._id)) === 3,
      "El intento rechazado no vuelve a tocar el stock"
    )

    // ---- cambio de estado normal (sin tocar el stock) ----
    res = await api("PATCH", `/orders/${userOrder._id}/status`, {
      token,
      body: { status: "paid" }
    })

    assert(
      res.status === 200 &&
        res.body.data.status === "paid" &&
        res.body.data.history.length === 2 &&
        res.body.data.history[1].status === "paid" &&
        res.body.data.history[1].note === "",
      "PATCH /orders/:id/status pasa la orden a paid y agrega la entrada al historial"
    )
    assert(
      (await stockOf(productA._id)) === 4 && (await stockOf(productB._id)) === 3,
      "Un cambio de estado que no es cancelación no modifica el stock"
    )

    res = await api("PATCH", `/orders/${userOrder._id}/status`, {
      token,
      body: { status: "paid" }
    })

    assert(res.status === 409, `Repetir el mismo estado responde 409 (dio ${res.status})`)

    res = await api("PATCH", `/orders/${userOrder._id}/status`, {
      token,
      body: { status: "enviado" }
    })

    assert(
      res.status === 400,
      `PATCH /orders/:id/status con un estado inválido responde 400 (dio ${res.status})`
    )

    res = await api("PATCH", "/orders/123/status", { token, body: { status: "paid" } })

    assert(
      res.status === 400,
      `PATCH /orders/:id/status con id inválido responde 400 (dio ${res.status})`
    )

    res = await api("PATCH", `/orders/${new Types.ObjectId().toString()}/status`, {
      token,
      body: { status: "paid" }
    })

    assert(
      res.status === 404,
      `PATCH /orders/:id/status de una orden inexistente responde 404 (dio ${res.status})`
    )

    res = await api("GET", "/orders?status=cancelled", { token })

    const cancelledNumbers: string[] = (res.body?.data ?? []).map((order: any) => order.orderNumber)

    assert(
      cancelledNumbers.includes(guestOrder.orderNumber) &&
        !cancelledNumbers.includes(userOrder.orderNumber),
      "GET /orders?status=cancelled devuelve solo la orden cancelada"
    )

    console.log("\n🎉 Paso 2B verificado: órdenes de compra OK")
  } finally {
    // ---- limpieza: se borra todo lo que creó el script ----
    if (orderNumbers.length > 0) {
      await Order.deleteMany({ orderNumber: { $in: orderNumbers } })
    }

    await Cart.deleteMany({ sessionId: guestSession })

    if (orderUserId) {
      await Cart.deleteMany({ user: orderUserId })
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
