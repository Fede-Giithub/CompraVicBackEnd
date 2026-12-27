// Verificación end-to-end de la Etapa 3B: panel de administración (usuarios y
// cupones) y checkout con cupones.
//
// Levanta la app en un puerto libre y prueba por HTTP:
// - /admin/users: listado con filtros, bloquear/activar cuentas y cambio de rol
//   (incluye el bloqueo de auto-bloqueo y de quitarse el rol siendo el último admin)
// - /admin/coupons: CRUD completo y validaciones propias del cupón
// - /coupons/validate: cupón vigente, vencido, todavía no vigente, agotado,
//   compra mínima sin alcanzar y códigos inexistentes
// - /orders: creación de pedidos con y sin cupón (precios, stock y usos del cupón)
//
// Crea usuarios, cupones, una categoría y productos temporales, y los borra al
// terminar: se puede correr las veces que haga falta contra la base de desarrollo.
//
// OJO: el endpoint público /coupons/validate tiene rate limiting
// (COUPON_RATE_LIMIT_MAX, 60 cada 15 minutos por defecto). Si se corre el script
// muchas veces seguidas se puede ver un 429.
//
// Uso:
//   npm run verify:coupons

import { AddressInfo } from "node:net"
import bcrypt from "bcryptjs"
import mongoose from "mongoose"
// OJO: config/env es el primer import para que el .env esté cargado
import env from "../config/env"
import app from "../app"
import Cart from "../model/CartModel"
import Category from "../model/CategoryModel"
import Coupon from "../model/CouponModel"
import Order from "../model/OrderModel"
import Product from "../model/ProductModel"
import User from "../model/UserModel"

const SUFFIX = Date.now()
const PASSWORD = "verify1234"
// Todos los códigos de cupón del script arrancan con este prefijo (en mayúsculas:
// el validador normaliza el código antes de guardarlo)
const CODE_PREFIX = `VERIFY${SUFFIX}`
const CATEGORY_SLUG = `verify-coupons-cat-${SUFFIX}`
const PRODUCT_SLUG_PREFIX = `verify-coupons-prod-${SUFFIX}`

// Fechas relativas a hoy para armar cupones vigentes y vencidos
const inDays = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString()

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

const main = async (): Promise<void> => {
  await mongoose.connect(env.URI_DB)

  const server = app.listen(0)
  await new Promise<void>((resolve) => server.once("listening", () => resolve()))

  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  const regularEmail = `verify-coupons-user-${SUFFIX}@test.com`
  const adminEmail = `verify-coupons-admin-${SUFFIX}@test.com`

  const api = async (
    method: string,
    path: string,
    options: { token?: string; body?: unknown } = {}
  ): Promise<ApiResult> => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    })

    const text = await response.text()

    return { status: response.status, body: text ? JSON.parse(text) : null }
  }

  try {
    // ---- usuarios de prueba ----
    // El admin se crea directo en la base: /auth/register siempre crea usuarios comunes
    await User.create({
      email: adminEmail,
      password: await bcrypt.hash(PASSWORD, 10),
      name: "Admin Verify",
      role: "admin"
    })

    let res = await api("POST", "/auth/register", {
      body: { email: regularEmail, password: PASSWORD }
    })

    assert(res.status === 201, `POST /auth/register crea el usuario común (dio ${res.status})`)

    res = await api("POST", "/auth/login", {
      body: { email: regularEmail, password: PASSWORD }
    })

    assert(res.status === 200 && Boolean(res.body.token), "POST /auth/login del usuario común")
    const userToken: string = res.body.token

    res = await api("POST", "/auth/login", { body: { email: adminEmail, password: PASSWORD } })

    assert(res.status === 200 && Boolean(res.body.token), "POST /auth/login del admin")
    const adminToken: string = res.body.token

    // ---- panel de usuarios: listado y filtros (solo admin) ----
    res = await api("GET", "/admin/users", { token: userToken })

    assert(
      res.status === 403,
      `GET /admin/users con un usuario común responde 403 (dio ${res.status})`
    )

    res = await api("GET", "/admin/users")

    assert(res.status === 401, `GET /admin/users sin token responde 401 (dio ${res.status})`)

    res = await api("GET", `/admin/users?q=${encodeURIComponent(regularEmail)}`, {
      token: adminToken
    })

    assert(
      res.status === 200 &&
        res.body.data.length === 1 &&
        res.body.data[0].email === regularEmail &&
        res.body.data[0].role === "user" &&
        res.body.data[0].active === true &&
        typeof res.body.data[0].id === "string" &&
        !("password" in res.body.data[0]) &&
        !("addresses" in res.body.data[0]) &&
        res.body.meta.page === 1 &&
        res.body.meta.limit === 20 &&
        res.body.meta.total === 1,
      `GET /admin/users busca por email, pagina con meta y no expone el hash (dio ${res.status})`
    )

    const regularId: string = res.body.data[0].id

    res = await api(
      "GET",
      `/admin/users?q=${encodeURIComponent(`verify-coupons-admin-${SUFFIX}`)}&role=admin`,
      { token: adminToken }
    )

    assert(
      res.status === 200 && res.body.data.length === 1 && res.body.data[0].email === adminEmail,
      `GET /admin/users filtra por rol admin (dio ${res.status})`
    )

    const adminId: string = res.body.data[0].id

    res = await api("GET", "/admin/users?role=superadmin", { token: adminToken })

    assert(
      res.status === 400,
      `GET /admin/users con rol inválido responde 400 (dio ${res.status})`
    )

    // ---- panel de usuarios: bloquear / activar ----
    res = await api("PATCH", `/admin/users/${adminId}/status`, {
      token: adminToken,
      body: { active: false }
    })

    assert(res.status === 400, `Un admin no puede bloquear su propia cuenta: 400 (dio ${res.status})`)

    res = await api("PATCH", `/admin/users/${regularId}/status`, {
      token: adminToken,
      body: { active: false }
    })

    assert(
      res.status === 200 && res.body.data.active === false && res.body.data.id === regularId,
      `PATCH /admin/users/:id/status bloquea la cuenta (dio ${res.status})`
    )

    res = await api("GET", "/auth/me", { token: userToken })

    assert(
      res.status === 403,
      `El token de una cuenta bloqueada deja de servir al instante: 403 (dio ${res.status})`
    )

    res = await api("GET", "/admin/users?active=false", { token: adminToken })

    assert(
      res.status === 200 &&
        res.body.data.some((user: any) => user.id === regularId && user.active === false),
      `GET /admin/users?active=false lista la cuenta bloqueada (dio ${res.status})`
    )

    res = await api("PATCH", `/admin/users/${regularId}/status`, {
      token: adminToken,
      body: { active: true }
    })

    assert(
      res.status === 200 && res.body.data.active === true,
      `PATCH /admin/users/:id/status reactiva la cuenta (dio ${res.status})`
    )

    res = await api("GET", "/auth/me", { token: userToken })

    assert(
      res.status === 200,
      `La cuenta reactivada vuelve a poder usar su token (dio ${res.status})`
    )

    res = await api("PATCH", `/admin/users/${regularId}/status`, {
      token: adminToken,
      body: { active: "no-es-booleano" }
    })

    assert(
      res.status === 400,
      `PATCH de estado con active inválido responde 400 (dio ${res.status})`
    )

    res = await api("PATCH", `/admin/users/${new mongoose.Types.ObjectId()}/status`, {
      token: adminToken,
      body: { active: false }
    })

    assert(
      res.status === 404,
      `PATCH de estado con usuario inexistente responde 404 (dio ${res.status})`
    )

    res = await api("PATCH", "/admin/users/no-es-un-id/status", {
      token: adminToken,
      body: { active: false }
    })

    assert(
      res.status === 400,
      `PATCH de estado con id inválido responde 400 (dio ${res.status})`
    )

    // ---- panel de usuarios: cambio de rol ----
    res = await api("PATCH", `/admin/users/${regularId}/role`, {
      token: adminToken,
      body: { role: "admin" }
    })

    assert(
      res.status === 200 && res.body.data.role === "admin",
      `PATCH /admin/users/:id/role promueve a admin (dio ${res.status})`
    )

    res = await api("GET", "/admin/users", { token: userToken })

    assert(
      res.status === 200,
      `El token ya emitido entra al panel apenas cambia el rol: 200 (dio ${res.status})`
    )

    res = await api("PATCH", `/admin/users/${regularId}/role`, {
      token: adminToken,
      body: { role: "user" }
    })

    assert(
      res.status === 200 && res.body.data.role === "user",
      `PATCH /admin/users/:id/role quita el rol de admin (dio ${res.status})`
    )

    res = await api("GET", "/admin/users", { token: userToken })

    assert(
      res.status === 403,
      `Al perder el rol el token deja de entrar al panel: 403 (dio ${res.status})`
    )

    res = await api("PATCH", `/admin/users/${regularId}/role`, {
      token: adminToken,
      body: { role: "superadmin" }
    })

    assert(res.status === 400, `PATCH de rol con rol inválido responde 400 (dio ${res.status})`)

    // Quitarse el rol siendo el último admin activo dejaría el panel sin acceso.
    // Solo se puede probar si no hay otros admins activos en la base.
    const otherAdmins = await User.countDocuments({
      _id: { $ne: adminId },
      role: "admin",
      active: { $ne: false }
    })

    if (otherAdmins === 0) {
      res = await api("PATCH", `/admin/users/${adminId}/role`, {
        token: adminToken,
        body: { role: "user" }
      })

      assert(
        res.status === 400,
        `El último admin activo no puede quitarse el rol: 400 (dio ${res.status})`
      )
    } else {
      console.log(
        `ℹ️  Se omite la prueba del "último admin": hay ${otherAdmins} admin(s) activo(s) más en la base`
      )
    }

    // ---- cupones: alta en el panel (solo admin) ----
    const percentCode = `${CODE_PREFIX}-P10`
    const fixedCode = `${CODE_PREFIX}-F500`
    const expiredCode = `${CODE_PREFIX}-EXP`
    const futureCode = `${CODE_PREFIX}-FUT`
    const minCode = `${CODE_PREFIX}-MIN`
    const onceCode = `${CODE_PREFIX}-ONCE`
    const offCode = `${CODE_PREFIX}-OFF`
    const deleteCode = `${CODE_PREFIX}-DEL`

    const createCoupon = (body: Record<string, unknown>): Promise<ApiResult> =>
      api("POST", "/admin/coupons", { token: adminToken, body })

    res = await api("POST", "/admin/coupons", {
      token: userToken,
      body: { code: percentCode, type: "percent", value: 10, validTo: inDays(30) }
    })

    assert(
      res.status === 403,
      `POST /admin/coupons con un usuario común responde 403 (dio ${res.status})`
    )

    // Se manda el código en minúsculas: el validador lo normaliza a mayúsculas
    res = await createCoupon({
      code: percentCode.toLowerCase(),
      type: "percent",
      value: 10,
      validTo: inDays(30)
    })

    assert(
      res.status === 201 &&
        res.body.data.code === percentCode &&
        res.body.data.type === "percent" &&
        res.body.data.value === 10 &&
        res.body.data.minPurchase === 0 &&
        res.body.data.maxUses === null &&
        res.body.data.usedCount === 0 &&
        res.body.data.active === true &&
        typeof res.body.data.id === "string" &&
        !("_id" in res.body.data),
      `POST /admin/coupons normaliza el código a mayúsculas y arranca en 0 usos (dio ${res.status})`
    )

    const percentId: string = res.body.data.id

    res = await createCoupon({ code: percentCode, type: "percent", value: 5, validTo: inDays(10) })

    assert(
      res.status === 409,
      `POST /admin/coupons con un código repetido responde 409 (dio ${res.status})`
    )

    res = await createCoupon({
      code: `${CODE_PREFIX}-BAD1`,
      type: "percent",
      value: 150,
      validTo: inDays(10)
    })

    assert(
      res.status === 400,
      `POST /admin/coupons porcentual con value > 100 responde 400 (dio ${res.status})`
    )

    res = await createCoupon({
      code: `${CODE_PREFIX}-BAD2`,
      type: "fixed",
      value: 100,
      validFrom: inDays(10),
      validTo: inDays(5)
    })

    assert(
      res.status === 400,
      `POST /admin/coupons con validTo anterior a validFrom responde 400 (dio ${res.status})`
    )

    res = await createCoupon({ code: "con espacio!", type: "fixed", value: 100, validTo: inDays(10) })

    assert(
      res.status === 400,
      `POST /admin/coupons con caracteres inválidos en el código responde 400 (dio ${res.status})`
    )

    res = await createCoupon({ code: fixedCode, type: "fixed", value: 500, validTo: inDays(30) })

    assert(
      res.status === 201 && res.body.data.type === "fixed" && res.body.data.value === 500,
      `POST /admin/coupons crea un cupón de monto fijo (dio ${res.status})`
    )

    const fixedId: string = res.body.data.id

    res = await createCoupon({
      code: expiredCode,
      type: "percent",
      value: 20,
      validFrom: inDays(-10),
      validTo: inDays(-1)
    })

    assert(res.status === 201, `POST /admin/coupons acepta un cupón ya vencido (dio ${res.status})`)

    res = await createCoupon({
      code: futureCode,
      type: "percent",
      value: 20,
      validFrom: inDays(1),
      validTo: inDays(10)
    })

    assert(res.status === 201, `POST /admin/coupons acepta un cupón futuro (dio ${res.status})`)

    res = await createCoupon({
      code: minCode,
      type: "fixed",
      value: 100,
      minPurchase: 100000,
      validTo: inDays(30)
    })

    assert(
      res.status === 201 && res.body.data.minPurchase === 100000,
      `POST /admin/coupons guarda la compra mínima (dio ${res.status})`
    )

    res = await createCoupon({ code: onceCode, type: "fixed", value: 100, maxUses: 1, validTo: inDays(30) })

    assert(
      res.status === 201 && res.body.data.maxUses === 1,
      `POST /admin/coupons guarda el máximo de usos (dio ${res.status})`
    )

    res = await createCoupon({
      code: offCode,
      type: "fixed",
      value: 100,
      validTo: inDays(30),
      active: false
    })

    assert(
      res.status === 201 && res.body.data.active === false,
      `POST /admin/coupons crea un cupón inactivo (dio ${res.status})`
    )

    // ---- cupones: listado, detalle, edición y borrado ----
    res = await api("GET", `/admin/coupons?q=VERIFY${SUFFIX}`, { token: adminToken })

    assert(
      res.status === 200 &&
        res.body.meta.total === 7 &&
        res.body.data.every((coupon: any) => coupon.code.startsWith(CODE_PREFIX)),
      `GET /admin/coupons busca por código y pagina con meta (dio ${res.status})`
    )

    res = await api("GET", "/admin/coupons?active=false&limit=999", { token: adminToken })

    assert(res.status === 400, `GET /admin/coupons con limit > 100 responde 400 (dio ${res.status})`)

    res = await api("GET", `/admin/coupons/${percentId}`, { token: adminToken })

    assert(
      res.status === 200 && res.body.data.id === percentId && res.body.data.code === percentCode,
      `GET /admin/coupons/:id devuelve el cupón (dio ${res.status})`
    )

    res = await api("GET", `/admin/coupons/${new mongoose.Types.ObjectId()}`, { token: adminToken })

    assert(res.status === 404, `GET /admin/coupons/:id inexistente responde 404 (dio ${res.status})`)

    res = await api("PATCH", `/admin/coupons/${fixedId}`, { token: adminToken, body: { value: 700 } })

    assert(
      res.status === 200 && res.body.data.value === 700 && res.body.data.code === fixedCode,
      `PATCH /admin/coupons/:id actualiza solo el campo enviado (dio ${res.status})`
    )

    res = await api("PATCH", `/admin/coupons/${percentId}`, { token: adminToken, body: { value: 150 } })

    assert(
      res.status === 400,
      `PATCH /admin/coupons/:id con porcentaje > 100 responde 400 (dio ${res.status})`
    )

    res = await api("PATCH", `/admin/coupons/${percentId}`, { token: adminToken, body: {} })

    assert(res.status === 400, `PATCH /admin/coupons/:id con body vacío responde 400 (dio ${res.status})`)

    res = await createCoupon({ code: deleteCode, type: "fixed", value: 50, validTo: inDays(30) })

    const deleteId: string = res.body.data.id

    res = await api("DELETE", `/admin/coupons/${deleteId}`, { token: adminToken })

    assert(
      res.status === 200 && res.body.data.id === deleteId,
      `DELETE /admin/coupons/:id borra el cupón (dio ${res.status})`
    )

    res = await api("GET", `/admin/coupons/${deleteId}`, { token: adminToken })

    assert(res.status === 404, `El cupón borrado ya no existe: 404 (dio ${res.status})`)

    // ---- validación pública del cupón (POST /coupons/validate) ----
    const validate = (code: string, subtotal: number): Promise<ApiResult> =>
      api("POST", "/coupons/validate", { body: { code, subtotal } })

    res = await validate(percentCode, 2000)

    assert(
      res.status === 200 &&
        res.body.data.valid === true &&
        res.body.data.code === percentCode &&
        res.body.data.subtotal === 2000 &&
        res.body.data.discount === 200 &&
        res.body.data.total === 1800 &&
        res.body.data.coupon?.id === percentId,
      `POST /coupons/validate aplica el 10% sobre 2000 -> descuento 200 y total 1800 (dio ${res.status})`
    )

    res = await validate(percentCode.toLowerCase(), 2000)

    assert(
      res.status === 200 && res.body.data.valid === true && res.body.data.code === percentCode,
      `POST /coupons/validate acepta el código en minúsculas y lo devuelve normalizado (dio ${res.status})`
    )

    res = await validate(fixedCode, 5000)

    assert(
      res.status === 200 &&
        res.body.data.valid === true &&
        res.body.data.discount === 700 &&
        res.body.data.total === 4300,
      `POST /coupons/validate usa el valor editado del cupón fijo (700) (dio ${res.status})`
    )

    res = await validate(fixedCode, 200)

    assert(
      res.status === 200 &&
        res.body.data.valid === true &&
        res.body.data.discount === 200 &&
        res.body.data.total === 0,
      `El descuento nunca supera al subtotal: 500 sobre 200 deja el total en 0 (dio ${res.status})`
    )

    res = await validate(expiredCode, 5000)

    assert(
      res.status === 200 &&
        res.body.data.valid === false &&
        res.body.data.discount === 0 &&
        res.body.data.total === 5000 &&
        res.body.data.message === "El cupón está vencido",
      `POST /coupons/validate rechaza un cupón vencido sin descontar nada (dio ${res.status})`
    )

    res = await validate(futureCode, 5000)

    assert(
      res.status === 200 &&
        res.body.data.valid === false &&
        res.body.data.message === "El cupón todavía no está vigente",
      `POST /coupons/validate rechaza un cupón que todavía no arrancó (dio ${res.status})`
    )

    res = await validate(offCode, 5000)

    assert(
      res.status === 200 &&
        res.body.data.valid === false &&
        res.body.data.message === "El cupón no está activo",
      `POST /coupons/validate rechaza un cupón inactivo (dio ${res.status})`
    )

    res = await validate(minCode, 1000)

    assert(
      res.status === 200 &&
        res.body.data.valid === false &&
        String(res.body.data.message).includes("compra mínima"),
      `POST /coupons/validate avisa cuando no se alcanza la compra mínima (dio ${res.status})`
    )

    res = await validate(`NOEXISTE-${SUFFIX}`, 5000)

    assert(
      res.status === 200 &&
        res.body.data.valid === false &&
        res.body.data.message === "El cupón no existe",
      `POST /coupons/validate responde 200 con valid: false si el código no existe (dio ${res.status})`
    )

    res = await api("POST", "/coupons/validate", { body: { code: "ab", subtotal: 100 } })

    assert(res.status === 400, `POST /coupons/validate con código inválido responde 400 (dio ${res.status})`)

    res = await api("POST", "/coupons/validate", { body: { code: percentCode } })

    assert(res.status === 400, `POST /coupons/validate sin subtotal responde 400 (dio ${res.status})`)

    const percentAfterValidate = await Coupon.findById(percentId).lean()

    assert(
      percentAfterValidate?.usedCount === 0,
      "Validar un cupón no reserva usos: usedCount sigue en 0"
    )

    // ---- pedidos con cupones (POST /orders) ----
    // Los pedidos nacen del carrito activo del usuario: se agregan los productos
    // con POST /cart/items y se confirma la compra con POST /orders.
    // Un índice único viejo (ej: de una versión anterior del pedido) haría fallar
    // cualquier pedido nuevo con 409: mejor avisar acá que perderse con el error.
    // Se limpia con `npm run migrate:order-indexes`.
    const declaredIndexes = new Set(
      Order.schema.indexes().map(([fields]) => Object.keys(fields).sort().join(","))
    )
    const staleIndexes = (await Order.collection.indexes()).filter(
      (index) =>
        index.name !== "_id_" && !declaredIndexes.has(Object.keys(index.key).sort().join(","))
    )

    assert(
      staleIndexes.length === 0,
      staleIndexes.length === 0
        ? "La colección orders está libre de índices viejos"
        : `La colección orders tiene índices viejos (${staleIndexes
            .map((index) => index.name)
            .join(", ")}): corré npm run migrate:order-indexes y volvé a probar`
    )

    const category = await Category.create({
      name: `Verify Cat ${SUFFIX}`,
      slug: CATEGORY_SLUG
    })

    // Con precio de oferta: se cobra el de oferta (1500) y no el de lista (2000)
    const productA = await Product.create({
      name: "Verify Producto A",
      slug: `${PRODUCT_SLUG_PREFIX}-a`,
      sku: `VERIFY-${SUFFIX}-A`,
      category: category._id,
      price: 2000,
      discountPrice: 1500,
      stock: 10
    })

    // Sin precio de oferta: se cobra el precio de lista
    const productB = await Product.create({
      name: "Verify Producto B",
      slug: `${PRODUCT_SLUG_PREFIX}-b`,
      sku: `VERIFY-${SUFFIX}-B`,
      category: category._id,
      price: 500,
      stock: 100
    })

    // Inactivo: no se puede comprar
    const productC = await Product.create({
      name: "Verify Producto C",
      slug: `${PRODUCT_SLUG_PREFIX}-c`,
      sku: `VERIFY-${SUFFIX}-C`,
      category: category._id,
      price: 100,
      stock: 5,
      active: false
    })

    const productAId = String(productA._id)
    const productBId = String(productB._id)
    const productCId = String(productC._id)

    // Regla de envío esperada, escrita acá de forma independiente (igual que
    // verifyOrders) para no comparar la implementación contra sí misma
    const expectedShipping = (subtotal: number): number => {
      const freeShipping = env.FREE_SHIPPING_THRESHOLD > 0 && subtotal >= env.FREE_SHIPPING_THRESHOLD

      return freeShipping ? 0 : env.SHIPPING_FLAT_COST
    }

    const buyer = {
      name: "Comprador Verify",
      email: `verify-coupons-buyer-${SUFFIX}@test.com`,
      phone: "+54 11 4444-5555"
    }

    const shippingAddress = {
      street: "Av. Siempre Viva",
      number: "742",
      apartment: "",
      postalCode: "1900",
      city: "La Plata",
      province: "Buenos Aires"
    }

    // Confirma la compra del carrito del usuario logueado (cupón opcional)
    const placeOrder = (couponCode?: string | null): Promise<ApiResult> =>
      api("POST", "/orders", {
        token: userToken,
        body: {
          buyer,
          shippingAddress,
          paymentMethod: "transfer",
          ...(couponCode ? { couponCode } : {})
        }
      })

    // Vacía el carrito del usuario entre escenarios
    const clearCart = (): Promise<ApiResult> => api("DELETE", "/cart", { token: userToken })

    res = await api("POST", "/orders", {
      body: { buyer, shippingAddress, paymentMethod: "transfer" }
    })

    assert(
      res.status === 400 && String(res.body.error).includes("x-session-id"),
      `POST /orders sin token ni x-session-id responde 400 (dio ${res.status})`
    )

    res = await placeOrder()

    assert(
      res.status === 400 && String(res.body.error).includes("carrito está vacío"),
      `POST /orders con el carrito vacío responde 400 (dio ${res.status})`
    )

    res = await api("POST", "/cart/items", {
      token: userToken,
      body: { productId: productAId, quantity: 2 }
    })

    assert(
      res.status === 200,
      `POST /cart/items agrega el producto al carrito del usuario logueado (dio ${res.status})`
    )

    // Cupón porcentual (10%) sobre el precio de oferta: 2 x 1500 = 3000 -> 300
    res = await placeOrder(percentCode.toLowerCase())

    const orderA = res.body.data
    const shippingA = expectedShipping(3000)

    assert(
      res.status === 201 &&
        orderA.subtotal === 3000 &&
        orderA.discount === 300 &&
        orderA.shippingCost === shippingA &&
        orderA.total === 2700 + shippingA &&
        orderA.couponCode === percentCode &&
        orderA.status === "pending" &&
        String(orderA.user) === regularId &&
        orderA.items.length === 1 &&
        orderA.items[0].productId === productAId &&
        orderA.items[0].price === 1500 &&
        orderA.items[0].quantity === 2 &&
        Boolean(orderA.orderNumber),
      `POST /orders cobra el precio de oferta y aplica el cupón: 3000 - 300 + envío ${shippingA} = ${2700 + shippingA} (dio ${res.status})`
    )

    const couponAfterOrderA = await Coupon.findById(percentId).lean()
    const productAAfterOrderA = await Product.findById(productA._id).lean()
    const cartAfterOrderA = await Cart.findOne({ user: regularId }).lean()

    assert(
      couponAfterOrderA?.usedCount === 1 && productAAfterOrderA?.stock === 8,
      "El pedido suma 1 uso al cupón y descuenta el stock vendido (2 unidades)"
    )

    assert(
      (cartAfterOrderA?.items ?? []).length === 0,
      "Al confirmar la compra el carrito queda vacío"
    )

    // Sin cupón: 2 x 500 = 1000, se cobra el precio de lista de B
    res = await api("POST", "/cart/items", {
      token: userToken,
      body: { productId: productBId, quantity: 2 }
    })

    assert(
      res.status === 200,
      `POST /cart/items vuelve a agregar ítems después de una compra (dio ${res.status})`
    )

    res = await placeOrder()

    const orderB = res.body.data
    const shippingB = expectedShipping(1000)

    assert(
      res.status === 201 &&
        orderB.subtotal === 1000 &&
        orderB.discount === 0 &&
        orderB.total === 1000 + shippingB &&
        orderB.couponCode === null &&
        orderB.items.length === 1 &&
        orderB.items[0].productId === productBId &&
        orderB.items[0].price === 500 &&
        orderB.items[0].quantity === 2,
      `POST /orders sin cupón usa el precio de lista y no descuenta nada (dio ${res.status})`
    )

    // Cupón de un solo uso: el primer pedido lo gasta, el segundo ya no puede
    await api("POST", "/cart/items", { token: userToken, body: { productId: productAId, quantity: 1 } })
    // Pausa mínima para que este pedido tenga un createdAt posterior al anterior
    await sleep(20)

    res = await placeOrder(onceCode)

    const orderOnce = res.body.data
    const shippingOnce = expectedShipping(1500)

    assert(
      res.status === 201 &&
        orderOnce.subtotal === 1500 &&
        orderOnce.discount === 100 &&
        orderOnce.total === 1400 + shippingOnce &&
        orderOnce.couponCode === onceCode,
      `POST /orders con cupón de un solo uso: 1500 - 100 + envío ${shippingOnce} = ${1400 + shippingOnce} (dio ${res.status})`
    )

    const onceOrderId: string = orderOnce._id
    const couponAfterOnce = await Coupon.findOne({ code: onceCode }).lean()

    assert(couponAfterOnce?.usedCount === 1, "El cupón de un solo uso quedó con usedCount en 1")

    // El mismo cupón, ya agotado: 400 y el carrito queda como estaba
    res = await api("POST", "/cart/items", {
      token: userToken,
      body: { productId: productAId, quantity: 1 }
    })

    assert(
      res.status === 200,
      `POST /cart/items agrega el ítem para el intento siguiente (dio ${res.status})`
    )

    res = await placeOrder(onceCode)

    assert(
      res.status === 400 && String(res.body.error).includes("máximo de usos"),
      `Un cupón agotado no se puede volver a usar en el checkout: 400 (dio ${res.status})`
    )

    const cartAfterRejected = await Cart.findOne({ user: regularId }).lean()
    const productAAfterOnce = await Product.findById(productA._id).lean()

    assert(
      (cartAfterRejected?.items ?? []).length === 1 && productAAfterOnce?.stock === 7,
      "El pedido rechazado por cupón agotado no vacía el carrito ni descuenta stock (A sigue en 7)"
    )

    res = await placeOrder(expiredCode)

    assert(
      res.status === 400 && String(res.body.error).includes("vencido"),
      `POST /orders con cupón vencido responde 400 (dio ${res.status})`
    )

    // Pedido rechazado por stock: el producto ya está en el carrito y se queda sin
    // stock antes de confirmar (mismo truco que verifyOrders)
    await Product.updateOne({ _id: productA._id }, { $set: { stock: 0 } })

    res = await placeOrder(percentCode)

    assert(
      res.status === 409 && String(res.body.error).includes("sin stock"),
      `POST /orders sin stock suficiente responde 409 (dio ${res.status})`
    )

    const couponAfterFailedOrders = await Coupon.findById(percentId).lean()
    const productAAfterFailedOrders = await Product.findById(productA._id).lean()

    assert(
      couponAfterFailedOrders?.usedCount === 1 && productAAfterFailedOrders?.stock === 0,
      "Los pedidos rechazados no consumen usos del cupón ni descuentan stock"
    )

    // Se devuelve el stock de A a su valor real (10 - 2 - 1 = 7) y se vacía el
    // carrito para los escenarios que siguen
    await Product.updateOne({ _id: productA._id }, { $set: { stock: 7 } })
    await clearCart()

    res = await api("POST", "/cart/items", {
      token: userToken,
      body: { productId: productCId, quantity: 1 }
    })

    assert(
      res.status === 404,
      `Un producto inactivo no se puede agregar al carrito: 404 (dio ${res.status})`
    )

    res = await api("POST", "/cart/items", {
      token: userToken,
      body: { productId: String(new mongoose.Types.ObjectId()), quantity: 1 }
    })

    assert(
      res.status === 404,
      `Un producto inexistente tampoco se puede agregar al carrito: 404 (dio ${res.status})`
    )

    res = await api("POST", "/cart/items", {
      token: userToken,
      body: { productId: "no-es-un-id", quantity: 1 }
    })

    assert(
      res.status === 400,
      `POST /cart/items con productId inválido responde 400 (dio ${res.status})`
    )

    res = await api("POST", "/orders", {
      token: userToken,
      body: { buyer, shippingAddress, paymentMethod: "efectivo" }
    })

    assert(
      res.status === 400,
      `POST /orders con un método de pago inválido responde 400 (dio ${res.status})`
    )

    // ---- historial de pedidos del usuario (GET /orders/my) ----
    res = await api("GET", "/orders/my")

    assert(res.status === 401, `GET /orders/my sin token responde 401 (dio ${res.status})`)

    res = await api("GET", "/orders/my", { token: userToken })

    assert(
      res.status === 200 &&
        res.body.meta.total === 3 &&
        res.body.meta.page === 1 &&
        res.body.meta.limit === 12 &&
        res.body.meta.pages === 1 &&
        res.body.data.length === 3 &&
        res.body.data[0]._id === onceOrderId &&
        res.body.data.every((order: any) => String(order.user) === regularId),
      `GET /orders/my devuelve los pedidos del usuario del más nuevo al más viejo (dio ${res.status})`
    )

    assert(
      res.body.data[0].discount === 100 && res.body.data[0].couponCode === onceCode,
      "El pedido guarda el descuento y el código del cupón que se usó"
    )

    res = await api("GET", `/orders/${onceOrderId}`, { token: userToken })

    assert(
      res.status === 200 &&
        res.body.data.discount === 100 &&
        res.body.data.couponCode === onceCode &&
        res.body.data.subtotal === 1500,
      `GET /orders/:id devuelve el pedido con su descuento y cupón (dio ${res.status})`
    )

    res = await api("GET", "/orders/my?limit=1", { token: userToken })

    assert(
      res.status === 200 &&
        res.body.data.length === 1 &&
        res.body.meta.limit === 1 &&
        res.body.meta.pages === 3 &&
        res.body.meta.total === 3,
      `GET /orders/my pagina con ?limit=1 (dio ${res.status})`
    )

    res = await api("GET", "/orders/my?limit=abc", { token: userToken })

    assert(res.status === 400, `GET /orders/my con limit inválido responde 400 (dio ${res.status})`)

    res = await api("GET", "/orders/my", { token: adminToken })

    assert(
      res.status === 200 && res.body.meta.total === 0 && res.body.data.length === 0,
      `GET /orders/my solo muestra los pedidos propios: el admin no ve los ajenos (dio ${res.status})`
    )

    console.log("\n🎉 Todo OK: panel de usuarios, cupones y checkout con cupones")
  } finally {
    // Solo se borra lo que creó este script: nada de vaciar colecciones enteras
    const testUsers = await User.find({
      email: { $in: [regularEmail, adminEmail] }
    })
      .select("_id")
      .lean()

    await Order.deleteMany({ user: { $in: testUsers.map((user) => user._id) } })
    await Cart.deleteMany({ user: { $in: testUsers.map((user) => user._id) } })
    await Coupon.deleteMany({ code: { $regex: `^${CODE_PREFIX}` } })
    await Product.deleteMany({ slug: { $regex: `^${PRODUCT_SLUG_PREFIX}` } })
    await Category.deleteMany({ slug: CATEGORY_SLUG })
    await User.deleteMany({ email: { $in: [regularEmail, adminEmail] } })
    server.close()
    await mongoose.disconnect()
  }
}

main().catch((error) => {
  console.error("\n💥 Falló la verificación:", error instanceof Error ? error.message : error)
  process.exit(1)
})
