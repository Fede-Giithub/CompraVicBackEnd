// Verificación end-to-end de la Fase 4 / Etapa 4C: recomendaciones del catálogo
//
// - GET /products/:id/related: productos de la misma categoría y, si faltan,
//   con tags en común. Nunca devuelve el producto consultado, ni agotados,
//   inactivos o eliminados; la categoría viaja populada. Id inválido -> 400,
//   producto inexistente -> 404.
// - GET /recommendations: invitado -> más vendidos (solo pedidos paid/delivered)
//   y, si faltan, destacados / lo más nuevo del catálogo. Con usuario logueado
//   -> productos de las categorías que compró, sin repetir lo que ya compró
//   (los pedidos cancelados no cuentan).
//
// No llama a OpenRouter: son solo consultas a MongoDB (no gasta tokens).
// Crea usuarios, categorías, productos y pedidos temporales, y los borra al
// terminar: se puede correr las veces que haga falta contra la base de desarrollo.
//
// Uso:
//   npm run verify:recommendations

import { AddressInfo } from "node:net"
import bcrypt from "bcryptjs"
import mongoose, { Types } from "mongoose"
// OJO: config/env es el primer import para que el .env esté cargado
import env from "../config/env"
import app from "../app"
import { OrderStatus } from "../interfaces/Iorder"
import Category from "../model/CategoryModel"
import Order from "../model/OrderModel"
import Product from "../model/ProductModel"
import User from "../model/UserModel"
import { RECOMMENDATIONS_LIMIT, RELATED_PRODUCTS_LIMIT } from "../services/recommendationService"

const SUFFIX = Date.now()
const PASSWORD = "verify1234"
const CATEGORY_A_SLUG = `verify-rec-cat-a-${SUFFIX}`
const CATEGORY_B_SLUG = `verify-rec-cat-b-${SUFFIX}`
const CATEGORY_C_SLUG = `verify-rec-cat-c-${SUFFIX}`
const PRODUCT_SLUG_PREFIX = `verify-rec-prod-${SUFFIX}`
// Tags con el sufijo del run: solo pueden coincidir con los productos del script
const TAG_ONE = `verify-rec-tag-uno-${SUFFIX}`
const TAG_TWO = `verify-rec-tag-dos-${SUFFIX}`

interface ApiResult {
  status: number
  // El body varía según el caso: se inspecciona en cada verificación
  body: any
}

const assert = (condition: unknown, message: string): void => {
  if (!condition) {
    throw new Error(`❌ ${message}`)
  }

  console.log(`✅ ${message}`)
}

const ids = (products: any[]): string[] => products.map((product) => String(product._id))

const main = async (): Promise<void> => {
  await mongoose.connect(env.URI_DB)

  const server = app.listen(0)
  await new Promise<void>((resolve) => server.once("listening", () => resolve()))

  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  const passwords = await bcrypt.hash(PASSWORD, 10)
  const buyerEmail = `verify-rec-buyer-${SUFFIX}@test.com`
  const fanEmail = `verify-rec-fan-${SUFFIX}@test.com`
  const newbieEmail = `verify-rec-newbie-${SUFFIX}@test.com`

  const createdOrderIds: Types.ObjectId[] = []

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
    // buyer: solo compra (es el que arma el ranking de más vendidos)
    // fan: compró en la categoría B; con su token se prueba la personalización
    // newbie: registrado pero sin compras -> cae al fallback
    const buyer = await User.create({
      email: buyerEmail,
      password: passwords,
      name: "Buyer Verify",
      role: "user"
    })

    const fan = await User.create({
      email: fanEmail,
      password: passwords,
      name: "Fan Verify",
      role: "user"
    })

    await User.create({
      email: newbieEmail,
      password: passwords,
      name: "Newbie Verify",
      role: "user"
    })

    let res = await api("POST", "/auth/login", { body: { email: fanEmail, password: PASSWORD } })

    assert(res.status === 200 && Boolean(res.body.token), "POST /auth/login del usuario con compras")

    const fanToken: string = res.body.token

    res = await api("POST", "/auth/login", { body: { email: newbieEmail, password: PASSWORD } })

    assert(res.status === 200 && Boolean(res.body.token), "POST /auth/login del usuario sin compras")

    const newbieToken: string = res.body.token

    // ---- categorías y productos de prueba ----
    const categoryA = await Category.create({ name: `Verify Rec A ${SUFFIX}`, slug: CATEGORY_A_SLUG })
    const categoryB = await Category.create({ name: `Verify Rec B ${SUFFIX}`, slug: CATEGORY_B_SLUG })
    const categoryC = await Category.create({ name: `Verify Rec C ${SUFFIX}`, slug: CATEGORY_C_SLUG })

    const makeProduct = (options: {
      suffix: string
      category: Types.ObjectId
      tags?: string[]
      stock?: number
      featured?: boolean
      active?: boolean
      deletedAt?: Date
    }) =>
      Product.create({
        name: `Verify Rec ${options.suffix} ${SUFFIX}`,
        slug: `${PRODUCT_SLUG_PREFIX}-${options.suffix.toLowerCase()}`,
        sku: `VERIFY-REC-${SUFFIX}-${options.suffix.toUpperCase()}`,
        category: options.category,
        price: 1000,
        stock: options.stock ?? 10,
        tags: options.tags ?? [],
        featured: options.featured ?? false,
        ...(options.active === undefined ? {} : { active: options.active }),
        ...(options.deletedAt ? { deletedAt: options.deletedAt } : {})
      })

    // Categoría A: p1 es el producto consultado en /products/:id/related
    const p1 = await makeProduct({ suffix: "P1", category: categoryA._id, tags: [TAG_ONE, TAG_TWO], featured: true })
    const p2 = await makeProduct({ suffix: "P2", category: categoryA._id, tags: [TAG_TWO], featured: true })
    const p3 = await makeProduct({ suffix: "P3", category: categoryA._id })
    // Estos tres nunca tienen que aparecer en una recomendación
    const p4 = await makeProduct({ suffix: "P4", category: categoryA._id, stock: 0, featured: true })
    const p5 = await makeProduct({ suffix: "P5", category: categoryA._id, active: false, featured: true })
    const p6 = await makeProduct({ suffix: "P6", category: categoryA._id, deletedAt: new Date(), featured: true })

    // Categoría B: la que compra el usuario "fan" (q4 agotado, q3 ya comprado)
    const q1 = await makeProduct({ suffix: "Q1", category: categoryB._id, tags: [TAG_ONE] })
    const q2 = await makeProduct({ suffix: "Q2", category: categoryB._id, tags: [TAG_TWO] })
    const q3 = await makeProduct({ suffix: "Q3", category: categoryB._id, tags: [TAG_TWO] })
    const q4 = await makeProduct({ suffix: "Q4", category: categoryB._id, tags: [TAG_ONE], stock: 0 })
    const q5 = await makeProduct({ suffix: "Q5", category: categoryB._id })
    const q6 = await makeProduct({ suffix: "Q6", category: categoryB._id })

    // Categoría C: un único producto con tag; sus relacionados salen solo por tag
    const r1 = await makeProduct({ suffix: "R1", category: categoryC._id, tags: [TAG_ONE] })

    // ---- GET /products/:id/related ----
    res = await api("GET", `/products/${p1._id}/related`)

    assert(
      res.status === 200 && res.body.success === true && Array.isArray(res.body.data),
      `GET /products/:id/related responde 200 con una lista (dio ${res.status})`
    )

    const related = res.body.data as any[]
    const relatedIds = ids(related)

    assert(
      related.length === RELATED_PRODUCTS_LIMIT,
      `Los relacionados se cortan en ${RELATED_PRODUCTS_LIMIT} productos (devolvió ${related.length})`
    )

    assert(
      relatedIds[0] === String(p2._id) && relatedIds[1] === String(p3._id),
      "Primero van los productos de la misma categoría (los destacados primero) y después los de tags en común"
    )

    assert(
      !relatedIds.includes(String(p1._id)),
      "El producto consultado nunca aparece entre sus propios relacionados"
    )

    assert(
      !relatedIds.includes(String(p4._id)) &&
        !relatedIds.includes(String(p5._id)) &&
        !relatedIds.includes(String(p6._id)) &&
        !relatedIds.includes(String(q4._id)),
      "Los relacionados excluyen agotados, inactivos y eliminados (soft delete)"
    )

    assert(
      related.every((product) => typeof product.category === "object" && product.category !== null),
      "Los relacionados vienen con la categoría populada (name y slug)"
    )

    assert(
      related[0].category.slug === CATEGORY_A_SLUG && related[2].category.slug !== CATEGORY_A_SLUG,
      "El tercer relacionado ya es de otra categoría: se completó con los tags en común"
    )

    res = await api("GET", `/products/${r1._id}/related`)

    const tagOnlyIds = ids(res.body?.data ?? [])

    assert(
      res.status === 200 &&
        tagOnlyIds.length === 2 &&
        tagOnlyIds[0] === String(p1._id) &&
        tagOnlyIds[1] === String(q1._id),
      `Un producto sin compañeros de categoría se completa solo con los tags en común (dio ${res.status})`
    )

    res = await api("GET", `/products/${new Types.ObjectId().toString()}/related`)

    assert(
      res.status === 404 && res.body.success === false,
      `GET /products/:id/related de un producto inexistente responde 404 (dio ${res.status})`
    )

    res = await api("GET", "/products/no-es-un-id/related")

    assert(
      res.status === 400,
      `GET /products/:id/related con un id inválido responde 400 (dio ${res.status})`
    )

    // ---- pedidos de prueba ----
    const createOrder = async (options: {
      user: Types.ObjectId
      email: string
      status: OrderStatus
      items: Array<{ product: { _id: Types.ObjectId; name: string }; price: number; quantity: number }>
    }): Promise<void> => {
      const subtotal = options.items.reduce((acc, item) => acc + item.price * item.quantity, 0)

      // Se pasa como array para que el tipado de create devuelva documentos y no
      // el overload de inserción múltiple
      const [order] = await Order.create([
        {
          orderNumber: `VERIFY-REC-${SUFFIX}-${createdOrderIds.length + 1}`,
          user: options.user,
          buyer: { name: "Verify Rec", email: options.email, phone: "+54 11 4444-5555" },
          shippingAddress: {
            street: "Av. Siempre Viva",
            number: "742",
            apartment: null,
            postalCode: "1900",
            city: "La Plata",
            province: "Buenos Aires"
          },
          items: options.items.map((item) => ({
            productId: item.product._id,
            name: item.product.name,
            price: item.price,
            quantity: item.quantity,
            image: null
          })),
          subtotal,
          discount: 0,
          shippingCost: 0,
          total: subtotal,
          status: options.status,
          paymentMethod: "transfer",
          paymentId: null,
          couponCode: null,
          history: [
            { status: options.status, date: new Date(), note: "Pedido de verificación" }
          ]
        }
      ])

      createdOrderIds.push(order._id)
    }

    // El comprador paga p3 (muchísimas unidades: queda primero en más vendidos).
    // Además deja un pedido pendiente enorme de q6: los pending (y los cancelled)
    // NO tienen que sumar en el ranking.
    await createOrder({
      user: buyer._id,
      email: buyerEmail,
      status: "paid",
      items: [{ product: p3, price: 1000, quantity: 500000 }]
    })
    await createOrder({
      user: buyer._id,
      email: buyerEmail,
      status: "pending",
      items: [{ product: q6, price: 1000, quantity: 900000 }]
    })

    // El "fan" compró en la categoría B (q3 x2) y en la A (p1 x1): B pesa más.
    // El pedido cancelado de q5 no tiene que contar ni como compra ni como gusto.
    await createOrder({
      user: fan._id,
      email: fanEmail,
      status: "paid",
      items: [
        { product: q3, price: 1000, quantity: 2 },
        { product: p1, price: 1000, quantity: 1 }
      ]
    })
    await createOrder({
      user: fan._id,
      email: fanEmail,
      status: "cancelled",
      items: [{ product: q5, price: 1000, quantity: 100 }]
    })

    // ---- GET /recommendations (invitado) ----
    res = await api("GET", "/recommendations")

    assert(
      res.status === 200 && res.body.success === true && Array.isArray(res.body.data),
      `GET /recommendations sin token responde 200 con una lista (dio ${res.status})`
    )

    const guestProducts = res.body.data as any[]
    const guestIds = guestProducts.map((product) => String(product._id))

    assert(
      guestProducts.length === RECOMMENDATIONS_LIMIT &&
        res.body.meta?.personalized === false &&
        res.body.meta?.strategy === "best-sellers",
      `Un invitado recibe ${RECOMMENDATIONS_LIMIT} recomendaciones sin personalizar (strategy best-sellers)`
    )

    assert(
      guestIds[0] === String(p3._id),
      "El primero de los más vendidos es el producto pagado: los pedidos pending y cancelled no suman"
    )

    assert(
      guestProducts.every(
        (product) =>
          product.stock > 0 &&
          product.active === true &&
          !product.deletedAt &&
          typeof product.category === "object" &&
          product.category !== null
      ),
      "Las recomendaciones solo traen productos públicos (activos, sin eliminar, con stock) y la categoría populada"
    )

    assert(
      !guestIds.includes(String(p4._id)) &&
        !guestIds.includes(String(p5._id)) &&
        !guestIds.includes(String(p6._id)) &&
        !guestIds.includes(String(q4._id)),
      "Nunca se recomiendan productos agotados, inactivos o eliminados"
    )

    res = await api("GET", "/recommendations", { token: "token-invalido" })

    assert(
      res.status === 401,
      `GET /recommendations con un token inválido responde 401 (dio ${res.status})`
    )

    // ---- GET /recommendations (usuario con compras: personalizado) ----
    res = await api("GET", "/recommendations", { token: fanToken })

    assert(
      res.status === 200 &&
        res.body.success === true &&
        res.body.meta?.personalized === true &&
        res.body.meta?.strategy === "history",
      `Con token, GET /recommendations personaliza con las compras del usuario (dio ${res.status})`
    )

    const fanProducts = res.body.data as any[]
    const fanIds = fanProducts.map((product) => String(product._id))
    const expectedFanIds = [
      String(q1._id),
      String(q2._id),
      String(q5._id),
      String(q6._id),
      String(p2._id),
      String(p3._id)
    ]

    assert(
      fanProducts.length === RECOMMENDATIONS_LIMIT &&
        expectedFanIds.every((id) => fanIds.includes(id)),
      "Las recomendaciones personalizadas son los productos disponibles de las categorías que compró"
    )

    assert(
      fanProducts.slice(0, 4).every((product) => product.category.slug === CATEGORY_B_SLUG) &&
        fanProducts.slice(4).every((product) => product.category.slug === CATEGORY_A_SLUG),
      "Primero van los productos de la categoría que más compró (B) y después los de la otra (A)"
    )

    assert(
      !fanIds.includes(String(p1._id)) && !fanIds.includes(String(q3._id)),
      "Lo que el usuario ya compró no se le vuelve a recomendar"
    )

    assert(
      !fanIds.includes(String(q4._id)) && !fanIds.includes(String(r1._id)),
      "Tampoco se recomiendan agotados ni productos de categorías que nunca compró"
    )

    // El pedido cancelado de q5 no cuenta: si contara, q5 sería una compra más y
    // no podría aparecer entre las recomendaciones
    assert(
      fanIds.includes(String(q5._id)),
      "Un pedido cancelado no marca el producto como comprado ni suma al gusto del usuario"
    )

    // ---- GET /recommendations (usuario sin compras: cae al fallback) ----
    res = await api("GET", "/recommendations", { token: newbieToken })

    assert(
      res.status === 200 &&
        res.body.meta?.personalized === false &&
        res.body.meta?.strategy === "best-sellers" &&
        String(res.body.data?.[0]?._id) === String(p3._id),
      `Un usuario sin compras recibe las mismas recomendaciones que un invitado (dio ${res.status})`
    )

    console.log("\n🎉 Todo OK: recomendaciones del catálogo (relacionados y home)")
  } finally {
    // Solo se borra lo que creó este script: nada de vaciar colecciones enteras
    await Order.deleteMany({ _id: { $in: createdOrderIds } })
    await Product.deleteMany({ slug: { $regex: `^${PRODUCT_SLUG_PREFIX}` } })
    await Category.deleteMany({
      slug: { $in: [CATEGORY_A_SLUG, CATEGORY_B_SLUG, CATEGORY_C_SLUG] }
    })
    await User.deleteMany({ email: { $in: [buyerEmail, fanEmail, newbieEmail] } })
    server.close()
    await mongoose.disconnect()
  }
}

main().catch((error) => {
  console.error("\n💥 Falló la verificación:", error instanceof Error ? error.message : error)
  process.exit(1)
})
