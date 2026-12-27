// Verificación end-to-end de la Etapa 3C: dashboard de métricas de negocio
// (GET /admin/dashboard, solo admin).
//
// Levanta la app en un puerto libre y compara la respuesta contra las mismas
// cuentas hechas directo en Mongo sobre los datos reales de la base:
// - permisos (sin token 401, usuario común 403) y validación de from/to
// - summary: facturado (paid + delivered), órdenes pagadas, ticket promedio y usuarios
// - ordersByStatus: los seis estados, con 0 en los que no tienen pedidos
// - salesByDay: un bucket por día (los días sin ventas en 0), en UTC
// - topProducts: top 5 por unidades vendidas (los pending/cancelled no suman)
// - lowStockProducts: activos y no eliminados con stock <= 5, de menor a mayor
//
// Crea usuarios, una categoría, productos y pedidos temporales, y los borra al
// terminar: se puede correr las veces que haga falta contra la base de desarrollo.
//
// Uso:
//   npm run verify:dashboard

import { AddressInfo } from "node:net"
import bcrypt from "bcryptjs"
import mongoose, { Types } from "mongoose"
// OJO: config/env es el primer import para que el .env esté cargado
import env from "../config/env"
import app from "../app"
import { ORDER_STATUSES, OrderStatus } from "../interfaces/Iorder"
import Category from "../model/CategoryModel"
import Order from "../model/OrderModel"
import Product from "../model/ProductModel"
import User from "../model/UserModel"
import { roundCurrency } from "../utils/pricing"

const SUFFIX = Date.now()
const PASSWORD = "verify1234"
const CATEGORY_SLUG = `verify-dashboard-cat-${SUFFIX}`
const PRODUCT_SLUG_PREFIX = `verify-dashboard-prod-${SUFFIX}`
const DAY_MS = 86_400_000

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

// Fecha UTC de hace N días a una hora fija: los pedidos de prueba caen siempre
// dentro del rango pedido y lejos del borde de un día
const daysAgo = (days: number, hourUtc = 12): Date => {
  const base = new Date(Date.now() - days * DAY_MS)

  return new Date(
    Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), hourUtc, 0, 0, 0)
  )
}

// Clave de día UTC (YYYY-MM-DD), igual que la usa salesByDay
const isoDay = (date: Date): string => date.toISOString().slice(0, 10)

const startOfUtcDay = (date: Date): Date =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))

const main = async (): Promise<void> => {
  await mongoose.connect(env.URI_DB)

  const server = app.listen(0)
  await new Promise<void>((resolve) => server.once("listening", () => resolve()))

  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  const regularEmail = `verify-dashboard-user-${SUFFIX}@test.com`
  const adminEmail = `verify-dashboard-admin-${SUFFIX}@test.com`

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
    // El admin se crea directo en la base: /auth/register siempre crea usuarios comunes
    await User.create({
      email: adminEmail,
      password: await bcrypt.hash(PASSWORD, 10),
      name: "Admin Verify",
      role: "admin"
    })

    const regularUser = await User.create({
      email: regularEmail,
      password: await bcrypt.hash(PASSWORD, 10),
      name: "User Verify",
      role: "user"
    })

    let res = await api("GET", "/admin/dashboard")

    assert(res.status === 401, `GET /admin/dashboard sin token responde 401 (dio ${res.status})`)

    res = await api("POST", "/auth/login", { body: { email: adminEmail, password: PASSWORD } })

    assert(res.status === 200 && Boolean(res.body.token), "POST /auth/login del admin")
    const adminToken: string = res.body.token

    res = await api("POST", "/auth/login", { body: { email: regularEmail, password: PASSWORD } })

    assert(res.status === 200 && Boolean(res.body.token), "POST /auth/login del usuario común")
    const userToken: string = res.body.token

    res = await api("GET", "/admin/dashboard", { token: userToken })

    assert(
      res.status === 403,
      `GET /admin/dashboard con un usuario común responde 403 (dio ${res.status})`
    )

    // ---- datos de prueba ----
    const category = await Category.create({
      name: `Verify Dashboard ${SUFFIX}`,
      slug: CATEGORY_SLUG
    })

    const makeProduct = (options: {
      suffix: string
      price: number
      stock: number
      active?: boolean
      deletedAt?: Date
    }) =>
      Product.create({
        name: `Verify Dashboard ${options.suffix} ${SUFFIX}`,
        slug: `${PRODUCT_SLUG_PREFIX}-${options.suffix}`,
        sku: `VERIFY-DASH-${SUFFIX}-${options.suffix.toUpperCase()}`,
        category: category._id,
        price: options.price,
        stock: options.stock,
        ...(options.active === undefined ? {} : { active: options.active }),
        ...(options.deletedAt ? { deletedAt: options.deletedAt } : {})
      })

    // stock 2: tiene que aparecer en lowStockProducts
    const productLow = await makeProduct({ suffix: "low", price: 100, stock: 2 })
    // stock 5: también aparece (el umbral es <= 5)
    const productMid = await makeProduct({ suffix: "mid", price: 50, stock: 5 })
    // stock alto: no aparece en la alerta
    const productHigh = await makeProduct({ suffix: "high", price: 200, stock: 50 })
    // inactivo con stock 1: no aparece (solo activos)
    const productInactive = await makeProduct({
      suffix: "inactive",
      price: 10,
      stock: 1,
      active: false
    })
    // eliminado (soft delete) con stock 1: no aparece
    const productDeleted = await makeProduct({
      suffix: "deleted",
      price: 10,
      stock: 1,
      deletedAt: new Date()
    })

    // Comprador y dirección de los pedidos de prueba (el modelo de la Fase 2 los
    // exige siempre, también en compras de invitado)
    const orderBuyer = {
      name: "User Verify",
      email: regularEmail,
      phone: "+54 11 4444-5555"
    }

    const orderShippingAddress = {
      street: "Av. Siempre Viva",
      number: "742",
      apartment: null,
      postalCode: "1900",
      city: "La Plata",
      province: "Buenos Aires"
    }

    const createOrder = async (options: {
      status: OrderStatus
      createdAt: Date
      product: { id: Types.ObjectId; name: string; price: number; quantity: number }
    }): Promise<Types.ObjectId> => {
      const subtotal = roundCurrency(options.product.price * options.product.quantity)

      // Se pasa como array para que el tipado de create devuelva documentos y no
      // el overload de inserción múltiple; timestamps: false conserva el createdAt
      // elegido (para ubicar el pedido en el día que interesa)
      const [order] = await Order.create(
        [
          {
            // El número de orden es único en la base: se arma con el sufijo del run
            orderNumber: `VERIFY-DASH-${SUFFIX}-${createdOrderIds.length + 1}`,
            user: regularUser._id,
            buyer: orderBuyer,
            shippingAddress: orderShippingAddress,
            items: [
              {
                productId: options.product.id,
                name: options.product.name,
                price: options.product.price,
                quantity: options.product.quantity,
                image: null
              }
            ],
            subtotal,
            discount: 0,
            shippingCost: 0,
            total: subtotal,
            status: options.status,
            paymentMethod: "transfer",
            paymentId: null,
            couponCode: null,
            history: [
              { status: options.status, date: options.createdAt, note: "Pedido de verificación" }
            ],
            createdAt: options.createdAt,
            updatedAt: options.createdAt
          }
        ],
        { timestamps: false }
      )

      createdOrderIds.push(order._id)

      return order._id
    }

    // Pagado hace 3 días: 5000 unidades x 100 = 500.000
    await createOrder({
      status: "paid",
      createdAt: daysAgo(3, 10),
      product: { id: productLow._id, name: productLow.name, price: 100, quantity: 5000 }
    })

    // Entregado el mismo día (15 UTC): 5000 x 50 = 250.000 -> ese día suma 2 órdenes
    await createOrder({
      status: "delivered",
      createdAt: daysAgo(3, 15),
      product: { id: productMid._id, name: productMid.name, price: 50, quantity: 5000 }
    })

    // Pendiente, preparando y cancelado: cuentan en ordersByStatus pero NO facturan
    await createOrder({
      status: "pending",
      createdAt: daysAgo(2, 9),
      product: { id: productHigh._id, name: productHigh.name, price: 200, quantity: 1 }
    })

    await createOrder({
      status: "preparing",
      createdAt: daysAgo(1, 9),
      product: { id: productHigh._id, name: productHigh.name, price: 300, quantity: 1 }
    })

    await createOrder({
      status: "cancelled",
      createdAt: daysAgo(2, 11),
      product: { id: productHigh._id, name: productHigh.name, price: 999, quantity: 1 }
    })

    // Pagado hace 60 días: queda fuera de los últimos 30 días por defecto
    await createOrder({
      status: "paid",
      createdAt: daysAgo(60, 12),
      product: { id: productHigh._id, name: productHigh.name, price: 400, quantity: 1 }
    })

    // Cuenta directa en Mongo de lo que el endpoint tiene que informar como
    // facturado: solo paid + delivered dentro del rango
    const expectedSummary = async (from: Date, to: Date) => {
      const [row] = await Order.aggregate<{ total: number; count: number }>([
        {
          $match: {
            status: { $in: ["paid", "delivered"] },
            createdAt: { $gte: from, $lte: to }
          }
        },
        { $group: { _id: null, total: { $sum: "$total" }, count: { $sum: 1 } } }
      ])

      const total = roundCurrency(row?.total ?? 0)
      const count = row?.count ?? 0

      return { total, count, averageTicket: count > 0 ? roundCurrency(total / count) : 0 }
    }

    // ---- rango por defecto: últimos 30 días (hoy incluido) ----
    res = await api("GET", "/admin/dashboard", { token: adminToken })

    assert(
      res.status === 200 && res.body.success === true,
      `GET /admin/dashboard responde 200 (dio ${res.status})`
    )

    const defaultData = res.body.data
    const defaultFrom = new Date(defaultData.range.from)
    const defaultTo = new Date(defaultData.range.to)
    const todayKey = isoDay(new Date())

    assert(
      defaultData.salesByDay.length === 30 &&
        defaultData.salesByDay[0].date === isoDay(daysAgo(29)) &&
        defaultData.salesByDay[29].date === todayKey,
      "Sin parámetros el rango es de 30 días: desde hace 29 días hasta hoy"
    )

    assert(
      defaultFrom.toISOString() === startOfUtcDay(daysAgo(29)).toISOString(),
      "Sin from el rango arranca a la medianoche UTC de hace 29 días"
    )

    const expectedDefault = await expectedSummary(defaultFrom, defaultTo)

    assert(
      defaultData.summary.totalRevenue === expectedDefault.total &&
        defaultData.summary.paidOrders === expectedDefault.count &&
        defaultData.summary.averageTicket === expectedDefault.averageTicket,
      `summary por defecto coincide con la base: facturado ${expectedDefault.total} en ${expectedDefault.count} órdenes (ticket ${expectedDefault.averageTicket})`
    )

    assert(
      defaultData.summary.totalUsers === (await User.countDocuments({})),
      "summary.totalUsers coincide con la cantidad de usuarios registrados"
    )

    // ---- rango explícito con fechas "solo día" (se toman en UTC) ----
    const fromDay = isoDay(daysAgo(70))
    const toDay = todayKey

    res = await api("GET", `/admin/dashboard?from=${fromDay}&to=${toDay}`, { token: adminToken })

    assert(
      res.status === 200,
      `GET /admin/dashboard?from=&to= responde 200 (dio ${res.status})`
    )

    const fullData = res.body.data
    const fullFrom = new Date(`${fromDay}T00:00:00.000Z`)
    const fullTo = new Date(`${toDay}T23:59:59.999Z`)

    assert(
      fullData.range.from === fullFrom.toISOString() && fullData.range.to === fullTo.toISOString(),
      "from toma el inicio del día y to el final del día (UTC), así el día elegido entra completo"
    )

    const fullSummary = await expectedSummary(fullFrom, fullTo)

    assert(
      fullData.summary.totalRevenue === fullSummary.total &&
        fullData.summary.paidOrders === fullSummary.count &&
        fullData.summary.averageTicket === fullSummary.averageTicket,
      `summary del rango ampliado coincide con la base: facturado ${fullSummary.total} en ${fullSummary.count} órdenes`
    )

    assert(
      fullData.summary.totalRevenue >= expectedDefault.total + 400,
      "El pedido pagado de hace 60 días entra recién al ampliar el rango (y no en los últimos 30)"
    )

    // ---- validación de from/to ----
    res = await api("GET", "/admin/dashboard?from=no-es-fecha", { token: adminToken })

    assert(
      res.status === 400 && Array.isArray(res.body.error?.from),
      `from con formato inválido responde 400 (dio ${res.status})`
    )

    res = await api("GET", `/admin/dashboard?from=${toDay}&to=${fromDay}`, { token: adminToken })

    assert(
      res.status === 400 && String(res.body.error).includes("posterior"),
      `from posterior a to responde 400 (dio ${res.status})`
    )

    const longFrom = isoDay(new Date(Date.now() - 400 * DAY_MS))

    res = await api("GET", `/admin/dashboard?from=${longFrom}&to=${toDay}`, { token: adminToken })

    assert(
      res.status === 400 && String(res.body.error).includes("366"),
      `Un rango de más de 366 días responde 400 (dio ${res.status})`
    )


    // ---- ordersByStatus: los seis estados siempre presentes ----
    assert(
      Object.keys(fullData.ordersByStatus).length === ORDER_STATUSES.length &&
        ORDER_STATUSES.every((status) => typeof fullData.ordersByStatus[status] === "number"),
      `ordersByStatus trae los ${ORDER_STATUSES.length} estados (incluido preparing)`
    )

    for (const status of ORDER_STATUSES) {
      const expectedCount = await Order.countDocuments({
        status,
        createdAt: { $gte: fullFrom, $lte: fullTo }
      })

      assert(
        fullData.ordersByStatus[status] === expectedCount,
        `ordersByStatus.${status} coincide con la base (${expectedCount})`
      )
    }

    const totalOrdersInRange = await Order.countDocuments({
      createdAt: { $gte: fullFrom, $lte: fullTo }
    })

    const statusSum = Object.values(fullData.ordersByStatus).reduce(
      (acc: number, value) => acc + Number(value),
      0
    )

    assert(
      statusSum === totalOrdersInRange,
      "La suma de ordersByStatus es el total de órdenes del rango"
    )

    // ---- salesByDay: un bucket por día, sin huecos y en orden ----
    const expectedDayCount =
      Math.floor(
        (startOfUtcDay(fullTo).getTime() - startOfUtcDay(fullFrom).getTime()) / DAY_MS
      ) + 1

    assert(
      fullData.salesByDay.length === expectedDayCount,
      `salesByDay trae un bucket por día (${expectedDayCount} días entre from y to)`
    )

    const consecutive = fullData.salesByDay.every(
      (bucket: any, index: number, list: any[]) =>
        index === 0 ||
        new Date(bucket.date).getTime() - new Date(list[index - 1].date).getTime() === DAY_MS
    )

    assert(consecutive, "salesByDay viene día por día sin huecos y en orden ascendente")

    const dailyRows = await Order.aggregate<{ _id: string; total: number; count: number }>([
      {
        $match: {
          status: { $in: ["paid", "delivered"] },
          createdAt: { $gte: fullFrom, $lte: fullTo }
        }
      },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "UTC" } },
          total: { $sum: "$total" },
          count: { $sum: 1 }
        }
      }
    ])

    const dailyByDate = new Map(dailyRows.map((row) => [row._id, row]))

    const dailyMismatch = fullData.salesByDay.find((bucket: any) => {
      const expected = dailyByDate.get(bucket.date)

      return (
        bucket.total !== roundCurrency(expected?.total ?? 0) ||
        bucket.count !== (expected?.count ?? 0)
      )
    })

    assert(!dailyMismatch, "Cada bucket de salesByDay coincide con las ventas reales de ese día")

    const salesSum = roundCurrency(
      fullData.salesByDay.reduce((acc: number, bucket: any) => acc + bucket.total, 0)
    )
    const countsSum = fullData.salesByDay.reduce(
      (acc: number, bucket: any) => acc + bucket.count,
      0
    )

    assert(
      salesSum === fullData.summary.totalRevenue && countsSum === fullData.summary.paidOrders,
      "La suma de salesByDay coincide con summary.totalRevenue y summary.paidOrders"
    )

    const testDayKey = isoDay(daysAgo(3))
    const testDayBucket = fullData.salesByDay.find((bucket: any) => bucket.date === testDayKey)

    assert(
      Boolean(testDayBucket) && testDayBucket.count >= 2 && testDayBucket.total >= 750000,
      `El día de los pedidos de prueba (${testDayKey}) suma al menos 2 órdenes por 750.000`
    )


    // ---- topProducts: hasta 5, por unidades vendidas ----
    assert(
      Array.isArray(fullData.topProducts) &&
        fullData.topProducts.length <= 5 &&
        fullData.topProducts.every(
          (product: any, index: number, list: any[]) =>
            index === 0 || list[index - 1].unitsSold >= product.unitsSold
        ),
      "topProducts devuelve hasta 5 productos ordenados por unidades vendidas"
    )

    const topLow = fullData.topProducts.find(
      (product: any) => product.productId === String(productLow._id)
    )
    const topMid = fullData.topProducts.find(
      (product: any) => product.productId === String(productMid._id)
    )

    assert(
      topLow?.unitsSold === 5000 &&
        topLow?.revenue === 500000 &&
        topLow?.name === productLow.name,
      "topProducts ubica al producto más vendido con sus unidades y recaudación"
    )

    assert(
      topMid?.unitsSold === 5000 && topMid?.revenue === 250000,
      "topProducts suma las unidades y subtotales del pedido entregado"
    )

    // productHigh solo tiene un pedido pagado (1 unidad x 400): los pending,
    // preparing y cancelled no suman. Si entra en el top, es con esas 1 unidad.
    const topHigh = fullData.topProducts.find(
      (product: any) => product.productId === String(productHigh._id)
    )

    assert(
      topHigh === undefined || (topHigh.unitsSold === 1 && topHigh.revenue === 400),
      "Los pedidos pending, preparing y cancelled no suman en topProducts"
    )

    // ---- lowStockProducts: activos con stock <= 5 ----
    const lowStockIds = fullData.lowStockProducts.map((product: any) => product.id)

    assert(
      Array.isArray(fullData.lowStockProducts) &&
        fullData.lowStockProducts.every(
          (product: any, index: number, list: any[]) =>
            typeof product.stock === "number" &&
            product.stock <= 5 &&
            (index === 0 || list[index - 1].stock <= product.stock)
        ),
      "lowStockProducts solo trae productos con stock <= 5 ordenados de menor a mayor"
    )

    assert(
      lowStockIds.includes(String(productLow._id)) &&
        lowStockIds.includes(String(productMid._id)),
      "lowStockProducts incluye los productos de prueba con stock 2 y 5"
    )

    assert(
      !lowStockIds.includes(String(productHigh._id)) &&
        !lowStockIds.includes(String(productInactive._id)) &&
        !lowStockIds.includes(String(productDeleted._id)),
      "lowStockProducts excluye los productos con stock alto, inactivos y eliminados"
    )

    const lowStockEntry = fullData.lowStockProducts.find(
      (product: any) => product.id === String(productLow._id)
    )

    assert(
      lowStockEntry?.slug === productLow.slug &&
        lowStockEntry?.sku === productLow.sku &&
        lowStockEntry?.price === 100 &&
        lowStockEntry?.discountPrice === null &&
        Boolean(lowStockEntry) &&
        !("_id" in lowStockEntry),
      "lowStockProducts devuelve los datos del producto con id string y sin _id"
    )

    console.log("\n🎉 Todo OK: dashboard de métricas de negocio")
  } finally {
    // Solo se borra lo que creó este script: nada de vaciar colecciones enteras
    await Order.deleteMany({ _id: { $in: createdOrderIds } })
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


