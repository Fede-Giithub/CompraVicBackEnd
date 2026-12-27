// Verificación end-to-end del Paso 2A de la Fase 2: carrito persistente.
//
// Levanta la app en un puerto libre, crea una categoría, productos temporales y
// un usuario, y prueba por HTTP el flujo completo del carrito: alta de ítems,
// suma de cantidades, validación de stock, advertencias por cambio de precio o
// de stock, baja de ítems, vaciado y fusión del carrito invitado con el del
// usuario logueado. Al terminar borra todo lo que creó (carritos, productos,
// categoría y usuario), así se puede correr las veces que haga falta.
//
// Uso:
//   npm run verify:cart

import { AddressInfo } from "node:net"
import mongoose, { Types } from "mongoose"
// OJO: config/env es el primer import para que el .env esté cargado
import env from "../config/env"
import app from "../app"
import Cart from "../model/CartModel"
import Category from "../model/CategoryModel"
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

const main = async (): Promise<void> => {
  await mongoose.connect(env.URI_DB)

  const server = app.listen(0)
  await new Promise<void>((resolve) => server.once("listening", () => resolve()))

  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  const guestSession = `cart-verify-${SUFFIX}-guest`
  const guestSession2 = `cart-verify-${SUFFIX}-guest2`
  const guestSession3 = `cart-verify-${SUFFIX}-guest3`
  const email = `verify-cart-${SUFFIX}@test.com`
  const sessions = [guestSession, guestSession2, guestSession3]

  let categoryId: Types.ObjectId | undefined
  let cartUserId: Types.ObjectId | undefined
  const productIds: Types.ObjectId[] = []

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

  try {
    // ---- categoría y productos temporales ----
    // P1: precio 1000 con oferta 800 -> precio final 800, stock 5
    // P2: precio 500 sin oferta, stock 2
    // P3: precio 300, stock 1 (se usa para el merge con stock agotado)
    const category = await Category.create({
      name: `Verify Cart ${SUFFIX}`,
      slug: `verify-cart-${SUFFIX}`
    })

    categoryId = category._id

    const productA = await Product.create({
      name: `Cart Verify A ${SUFFIX}`,
      slug: `cart-verify-a-${SUFFIX}`,
      description: "Producto temporal para verificar el carrito",
      stock: 5,
      category: category._id,
      price: 1000,
      discountPrice: 800
    })

    const productB = await Product.create({
      name: `Cart Verify B ${SUFFIX}`,
      slug: `cart-verify-b-${SUFFIX}`,
      description: "Producto temporal para verificar el carrito",
      stock: 2,
      category: category._id,
      price: 500
    })

    const productC = await Product.create({
      name: `Cart Verify C ${SUFFIX}`,
      slug: `cart-verify-c-${SUFFIX}`,
      description: "Producto temporal para verificar el carrito",
      stock: 1,
      category: category._id,
      price: 300
    })

    productIds.push(productA._id, productB._id, productC._id)

    const idA = String(productA._id)
    const idB = String(productB._id)
    const idC = String(productC._id)

    // ---- carrito vacío y validaciones de identificación ----
    let res = await api("GET", "/cart")

    assert(
      res.status === 200 &&
        res.body.data.items.length === 0 &&
        res.body.data.subtotal === 0 &&
        res.body.data.cartId === null,
      "GET /cart sin token ni x-session-id devuelve un carrito vacío"
    )

    res = await api("GET", "/cart", { sessionId: "corto" })

    assert(res.status === 400, `GET /cart con x-session-id inválido responde 400 (dio ${res.status})`)

    res = await api("POST", "/cart/items", { body: { productId: idA, quantity: 1 } })

    assert(
      res.status === 400,
      `POST /cart/items sin token ni x-session-id responde 400 (dio ${res.status})`
    )

    res = await api("POST", "/cart/items", {
      sessionId: guestSession,
      body: { productId: idA, quantity: 0 }
    })

    assert(res.status === 400, `POST /cart/items con quantity 0 responde 400 (dio ${res.status})`)

    // ---- agregar ítems al carrito del invitado ----
    res = await api("POST", "/cart/items", {
      sessionId: guestSession,
      body: { productId: idA, quantity: 2 }
    })

    assert(
      res.status === 200 &&
        res.body.data.items.length === 1 &&
        res.body.data.items[0].quantity === 2 &&
        res.body.data.items[0].currentPrice === 800 &&
        res.body.data.items[0].priceSnapshot === 800 &&
        res.body.data.items[0].lineTotal === 1600 &&
        res.body.data.subtotal === 1600 &&
        res.body.data.items[0].product.category?.slug === `verify-cart-${SUFFIX}`,
      "POST /cart/items agrega el producto con el precio de oferta (800) y la categoría populada"
    )

    // El mismo producto vuelve a entrar: se suman las cantidades
    res = await api("POST", "/cart/items", {
      sessionId: guestSession,
      body: { productId: idA, quantity: 1 }
    })

    assert(
      res.body.data.items.length === 1 &&
        res.body.data.items[0].quantity === 3 &&
        res.body.data.subtotal === 2400,
      "Un segundo POST del mismo producto suma la cantidad (3 x 800 = 2400)"
    )

    // Stock insuficiente: P2 tiene 2 unidades
    res = await api("POST", "/cart/items", {
      sessionId: guestSession,
      body: { productId: idB, quantity: 5 }
    })

    assert(
      res.status === 409,
      `POST /cart/items con más stock del disponible responde 409 (dio ${res.status})`
    )

    res = await api("POST", "/cart/items", {
      sessionId: guestSession,
      body: { productId: idB, quantity: 2 }
    })

    assert(
      res.status === 200 && res.body.data.items.length === 2 && res.body.data.subtotal === 3400,
      "POST /cart/items agrega el segundo producto (2400 + 2 x 500 = 3400)"
    )

    res = await api("POST", "/cart/items", {
      sessionId: guestSession,
      body: { productId: String(new Types.ObjectId()), quantity: 1 }
    })

    assert(
      res.status === 404,
      `POST /cart/items de un producto inexistente responde 404 (dio ${res.status})`
    )

    // Ya hay 3 unidades de P1 en el carrito: sumar 3 más pasa el stock (5)
    res = await api("POST", "/cart/items", {
      sessionId: guestSession,
      body: { productId: idA, quantity: 3 }
    })

    assert(
      res.status === 409,
      `Sumar más unidades de las que hay en stock responde 409 (dio ${res.status})`
    )

    // ---- actualizar cantidades ----
    // Cantidad 0 = el ítem se elimina
    res = await api("PATCH", `/cart/items/${idA}`, {
      sessionId: guestSession,
      body: { quantity: 0 }
    })

    assert(
      res.status === 200 && res.body.data.items.length === 1 && res.body.data.subtotal === 1000,
      "PATCH /cart/items/:id con quantity 0 elimina el ítem (queda solo B: 2 x 500 = 1000)"
    )

    res = await api("PATCH", `/cart/items/${idA}`, {
      sessionId: guestSession,
      body: { quantity: 2 }
    })

    assert(
      res.status === 404,
      `PATCH /cart/items/:id de un producto que no está en el carrito responde 404 (dio ${res.status})`
    )

    res = await api("POST", "/cart/items", {
      sessionId: guestSession,
      body: { productId: idA, quantity: 4 }
    })

    assert(
      res.status === 200 && res.body.data.subtotal === 4200,
      "Se vuelve a agregar A por 4 unidades (4 x 800 + 2 x 500 = 4200)"
    )

    res = await api("PATCH", `/cart/items/${idA}`, {
      sessionId: guestSession,
      body: { quantity: 6 }
    })

    assert(
      res.status === 409,
      `PATCH /cart/items/:id con más stock del disponible responde 409 (dio ${res.status})`
    )

    // ---- advertencias: el producto cambia de precio y baja el stock ----
    // A pasa a costar 600 (oferta) y quedan solo 2 unidades
    await Product.updateOne({ _id: productA._id }, { discountPrice: 600, stock: 2 })

    res = await api("GET", "/cart", { sessionId: guestSession })

    const changedA = res.body.data.warnings.find(
      (warning: any) => warning.type === "PRICE_CHANGED" && warning.productId === idA
    )
    const lowStockA = res.body.data.warnings.find(
      (warning: any) => warning.type === "INSUFFICIENT_STOCK" && warning.productId === idA
    )
    // El orden de los ítems es el de inserción (B quedó primero), así que se
    // busca el ítem por id en lugar de asumir una posición
    const itemA = res.body.data.items.find((item: any) => item.productId === idA)

    assert(
      itemA?.currentPrice === 600 &&
        itemA?.priceSnapshot === 800 &&
        itemA?.priceChanged === true &&
        itemA?.availableStock === 2 &&
        itemA?.lineTotal === 2400,
      "GET /cart usa el precio actual (600) y el lineTotal se recalcula al momento (4 x 600 = 2400)"
    )
    assert(
      changedA?.previousPrice === 800 && changedA?.currentPrice === 600,
      "GET /cart avisa PRICE_CHANGED con el precio anterior (800) y el actual (600)"
    )
    assert(
      lowStockA?.requestedQuantity === 4 && lowStockA?.availableStock === 2,
      "GET /cart avisa INSUFFICIENT_STOCK (4 en el carrito, 2 disponibles)"
    )
    assert(
      res.body.data.subtotal === 3400,
      `El subtotal se calcula con los precios actuales (4 x 600 + 2 x 500 = 3400, dio ${res.body.data.subtotal})`
    )

    // Bajar la cantidad al stock disponible deja solo la advertencia de precio
    res = await api("PATCH", `/cart/items/${idA}`, {
      sessionId: guestSession,
      body: { quantity: 2 }
    })

    assert(
      res.status === 200 &&
        res.body.data.items.find((item: any) => item.productId === idA)?.quantity === 2 &&
        res.body.data.subtotal === 2200 &&
        res.body.data.warnings.every((warning: any) => warning.type === "PRICE_CHANGED"),
      "PATCH /cart/items/:id a 2 unidades: desaparece la advertencia de stock (2 x 600 + 2 x 500 = 2200)"
    )

    // ---- producto inactivo: queda marcado pero no suma al subtotal ----
    await Product.updateOne({ _id: productB._id }, { active: false })

    res = await api("GET", "/cart", { sessionId: guestSession })

    assert(
      res.body.data.items.length === 1 &&
        res.body.data.items[0].productId === idA &&
        res.body.data.subtotal === 1200,
      "Un producto inactivo sale de los ítems comprables y del subtotal (2 x 600 = 1200)"
    )
    assert(
      res.body.data.unavailableItems.length === 1 &&
        res.body.data.unavailableItems[0].productId === idB &&
        res.body.data.unavailableItems[0].product.active === false &&
        res.body.data.warnings.some(
          (warning: any) => warning.type === "PRODUCT_UNAVAILABLE" && warning.productId === idB
        ),
      "El producto inactivo aparece en unavailableItems con su advertencia PRODUCT_UNAVAILABLE"
    )

    // ---- quitar un ítem y vaciar el carrito ----
    res = await api("DELETE", `/cart/items/${idB}`, { sessionId: guestSession })

    assert(
      res.status === 200 &&
        res.body.data.items.length === 1 &&
        res.body.data.unavailableItems.length === 0,
      "DELETE /cart/items/:id saca el ítem del carrito"
    )

    res = await api("DELETE", `/cart/items/${idB}`, { sessionId: guestSession })

    assert(
      res.status === 200 && res.body.data.items.length === 1,
      "DELETE /cart/items/:id de un producto que no está en el carrito es idempotente"
    )

    res = await api("DELETE", "/cart", { sessionId: guestSession })

    assert(
      res.status === 200 &&
        res.body.data.items.length === 0 &&
        res.body.data.subtotal === 0 &&
        res.body.data.totalQuantity === 0 &&
        res.body.data.sessionId === guestSession,
      "DELETE /cart vacía el carrito completo"
    )

    // ---- fusión del carrito invitado con el del usuario logueado ----
    // Se restauran los productos a un estado conocido: A = 800 (stock 5), B = 500 activo
    await Product.updateOne({ _id: productA._id }, { discountPrice: 800, stock: 5 })
    await Product.updateOne({ _id: productB._id }, { active: true, stock: 2 })

    res = await api("POST", "/cart/items", {
      sessionId: guestSession2,
      body: { productId: idA, quantity: 4 }
    })
    res = await api("POST", "/cart/items", {
      sessionId: guestSession2,
      body: { productId: idB, quantity: 1 }
    })

    assert(
      res.status === 200 && res.body.data.subtotal === 3700,
      "Carrito de invitado listo para fusionar (4 x 800 + 1 x 500 = 3700)"
    )

    // Usuario de prueba (registro y login por HTTP, como lo haría el front)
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

    cartUserId = testUser._id

    res = await api("POST", "/cart/merge", { body: { sessionId: guestSession2 } })

    assert(res.status === 401, `POST /cart/merge sin token responde 401 (dio ${res.status})`)

    res = await api("POST", "/cart/merge", { token, body: { sessionId: "corto" } })

    assert(
      res.status === 400,
      `POST /cart/merge con sessionId inválido responde 400 (dio ${res.status})`
    )

    // El usuario ya tenía A x3 en su propio carrito (armado con el token, sin sessionId)
    res = await api("POST", "/cart/items", {
      token,
      body: { productId: idA, quantity: 3 }
    })

    assert(
      res.status === 200 &&
        res.body.data.sessionId === null &&
        res.body.data.userId === userId &&
        res.body.data.items.length === 1 &&
        res.body.data.subtotal === 2400,
      "El usuario logueado tiene su propio carrito (3 x 800 = 2400)"
    )

    // Quedan 4 unidades de A: 3 del usuario + 4 del invitado se topan con el stock
    await Product.updateOne({ _id: productA._id }, { stock: 4 })

    res = await api("POST", "/cart/merge", { token, body: { sessionId: guestSession2 } })

    assert(
      res.status === 200 && res.body.merge.merged === 2 && res.body.merge.skipped === 0,
      "POST /cart/merge fusiona los 2 productos del invitado"
    )

    const mergedA = res.body.data.items.find((item: any) => item.productId === idA)
    const mergedB = res.body.data.items.find((item: any) => item.productId === idB)

    assert(
      mergedA?.quantity === 4 && mergedB?.quantity === 1 && res.body.data.subtotal === 3700,
      "El merge suma cantidades sin pasar el stock (A: 3 + 4 -> 4) y usa el precio actual"
    )
    assert(
      res.body.data.sessionId === null && res.body.data.userId === userId,
      "Después del merge el carrito queda solo a nombre del usuario"
    )

    const guestCartLeft = await Cart.exists({ sessionId: guestSession2 })

    assert(guestCartLeft === null, "El carrito del invitado se borra después del merge")

    res = await api("GET", "/cart", { sessionId: guestSession2 })

    assert(
      res.body.data.cartId === null && res.body.data.items.length === 0,
      "El invitado fusionado vuelve a ver un carrito vacío"
    )

    // ---- merge con productos que ya no se pueden comprar ----
    // C se agrega con stock 1 y después queda sin stock; B se agrega y luego se desactiva
    res = await api("POST", "/cart/items", {
      sessionId: guestSession3,
      body: { productId: idC, quantity: 1 }
    })
    res = await api("POST", "/cart/items", {
      sessionId: guestSession3,
      body: { productId: idB, quantity: 1 }
    })

    assert(
      res.status === 200,
      "Carrito de invitado con productos que dejarán de estar disponibles"
    )

    await Product.updateOne({ _id: productC._id }, { stock: 0 })
    await Product.updateOne({ _id: productB._id }, { active: false })

    res = await api("POST", "/cart/merge", { token, body: { sessionId: guestSession3 } })

    const skippedC = res.body.merge.skippedItems.find((item: any) => item.productId === idC)
    const skippedB = res.body.merge.skippedItems.find((item: any) => item.productId === idB)

    assert(
      res.status === 200 && res.body.merge.merged === 0 && res.body.merge.skipped === 2,
      "POST /cart/merge informa 2 ítems salteados y no toca el carrito del usuario"
    )
    assert(
      skippedC?.reason === "INSUFFICIENT_STOCK" && skippedB?.reason === "PRODUCT_UNAVAILABLE",
      "Los motivos del salteo son INSUFFICIENT_STOCK (sin stock) y PRODUCT_UNAVAILABLE (inactivo)"
    )

    const afterSkippedA = res.body.data.items.find((item: any) => item.productId === idA)
    const afterSkippedB = res.body.data.unavailableItems.find((item: any) => item.productId === idB)

    assert(
      afterSkippedA?.quantity === 4 &&
        afterSkippedB?.quantity === 1 &&
        res.body.data.subtotal === 3200,
      "El carrito del usuario no cambió con el merge salteado (A x4 = 3200 y B queda en unavailableItems)"
    )
    assert(
      (await Cart.exists({ sessionId: guestSession3 })) === null,
      "El carrito invitado también se borra cuando todos sus ítems se saltean"
    )

    // Un invitado sin carrito guardado no rompe el merge
    res = await api("POST", "/cart/merge", { token, body: { sessionId: guestSession } })

    assert(
      res.status === 200 && res.body.merge.merged === 0 && res.body.merge.skipped === 0,
      "POST /cart/merge con un sessionId sin carrito responde 200 sin cambios"
    )

    // ---- vaciar el carrito del usuario ----
    res = await api("DELETE", "/cart", { token })

    assert(
      res.status === 200 && res.body.data.items.length === 0 && res.body.data.subtotal === 0,
      "DELETE /cart con token vacía el carrito del usuario"
    )

    console.log("\n🎉 Paso 2A verificado: carrito persistente OK")
  } finally {
    // ---- limpieza: se borra todo lo que creó el script ----
    await Cart.deleteMany({ sessionId: { $in: sessions } })
    await User.deleteMany({ email })

    if (productIds.length > 0) {
      // Los carritos de usuarios reales podrían haber quedado apuntando a estos productos
      await Cart.updateMany({}, { $pull: { items: { product: { $in: productIds } } } })
      await Product.deleteMany({ _id: { $in: productIds } })
    }

    if (cartUserId) {
      await Cart.deleteMany({ user: cartUserId })
    }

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
