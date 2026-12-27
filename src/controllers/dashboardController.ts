import { NextFunction, Request, Response } from "express"
import { Types } from "mongoose"
import AppError from "../errors/AppError"
import { ORDER_STATUSES, OrderStatus } from "../interfaces/Iorder"
import Order from "../model/OrderModel"
import Product from "../model/ProductModel"
import User from "../model/UserModel"
import { cleanQuery } from "../utils/cleanQuery"
import { roundCurrency } from "../utils/pricing"
import {
  dashboardQuerySchema,
  DEFAULT_DASHBOARD_RANGE_DAYS,
  MAX_DASHBOARD_RANGE_DAYS
} from "../validators/dashboardValidator"

// Dashboard de métricas de negocio (Fase 3 / Etapa 3C).
// Todo se resuelve con agregaciones de Mongo en una sola respuesta para el panel.

const DAY_MS = 86_400_000
// Solo los pedidos efectivamente cobrados cuentan como venta: pending todavía no
// pagó y cancelled no factura.
const REVENUE_STATUSES: OrderStatus[] = ["paid", "delivered"]
const TOP_PRODUCTS_LIMIT = 5
// Alerta de reposición: productos activos con este stock o menos
export const LOW_STOCK_THRESHOLD = 5

interface DashboardRange {
  from: Date
  to: Date
}

interface SalesTotalsRow {
  _id: null
  total: number
  count: number
}

interface StatusCountRow {
  _id: OrderStatus
  count: number
}

interface DailySalesRow {
  _id: string
  total: number
  count: number
}

interface TopProductRow {
  _id: Types.ObjectId
  name: string
  unitsSold: number
  revenue: number
}

// Medianoche UTC del día de la fecha: es la clave con la que se agrupa salesByDay
const startOfUtcDay = (date: Date): Date =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))

// Rango efectivo: sin from/to se toman los últimos 30 días (hoy incluido) y se
// valida que from <= to y que el rango no sea desmedido
const resolveRange = (from?: Date, to?: Date): DashboardRange => {
  const end = to ?? new Date()
  const start =
    from ?? new Date(startOfUtcDay(end).getTime() - (DEFAULT_DASHBOARD_RANGE_DAYS - 1) * DAY_MS)

  if (start.getTime() > end.getTime()) {
    throw AppError.badRequest("La fecha from no puede ser posterior a la fecha to")
  }

  const days =
    Math.floor((startOfUtcDay(end).getTime() - startOfUtcDay(start).getTime()) / DAY_MS) + 1

  if (days > MAX_DASHBOARD_RANGE_DAYS) {
    throw AppError.badRequest(
      `El rango de fechas no puede superar los ${MAX_DASHBOARD_RANGE_DAYS} días`
    )
  }

  return { from: start, to: end }
}

class DashboardController {
  // GET http://localhost:3000/admin/dashboard?from=&to= (solo admin)
  // Una sola respuesta con todas las métricas de negocio del panel
  static getDashboard = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const query = dashboardQuerySchema.parse(cleanQuery(req.query))
      const { from, to } = resolveRange(query.from, query.to)

      // Los indicadores de pedidos se miden sobre el rango elegido
      const rangeMatch = { createdAt: { $gte: from, $lte: to } }
      const revenueMatch = { ...rangeMatch, status: { $in: REVENUE_STATUSES } }

      const [salesRows, statusRows, dailyRows, topRows, totalUsers, lowStock] = await Promise.all([
        // Facturado y cantidad de órdenes pagadas (paid + delivered)
        Order.aggregate<SalesTotalsRow>([
          { $match: revenueMatch },
          { $group: { _id: null, total: { $sum: "$total" }, count: { $sum: 1 } } }
        ]),
        // Órdenes por estado (después se completan en 0 los estados sin pedidos)
        Order.aggregate<StatusCountRow>([
          { $match: rangeMatch },
          { $group: { _id: "$status", count: { $sum: 1 } } }
        ]),
        // Ventas día por día: la clave es la fecha UTC (YYYY-MM-DD)
        Order.aggregate<DailySalesRow>([
          { $match: revenueMatch },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "UTC" } },
              total: { $sum: "$total" },
              count: { $sum: 1 }
            }
          },
          { $sort: { _id: 1 } }
        ]),
        // Top productos por unidades vendidas: se usa la foto del pedido (items),
        // así que un producto borrado igual aparece. La recaudación de cada ítem
        // es precio por cantidad (el pedido guarda el precio unitario).
        Order.aggregate<TopProductRow>([
          { $match: revenueMatch },
          { $unwind: "$items" },
          {
            $group: {
              _id: "$items.productId",
              name: { $first: "$items.name" },
              unitsSold: { $sum: "$items.quantity" },
              revenue: { $sum: { $multiply: ["$items.price", "$items.quantity"] } }
            }
          },
          { $sort: { unitsSold: -1, revenue: -1, _id: 1 } },
          { $limit: TOP_PRODUCTS_LIMIT }
        ]),
        // Los usuarios registrados no dependen del rango de fechas
        User.countDocuments({}),
        // Reposición: activos (y no eliminados) con stock <= umbral, más urgente primero
        Product.find({
          active: true,
          deletedAt: null,
          stock: { $lte: LOW_STOCK_THRESHOLD }
        })
          .sort({ stock: 1, name: 1 })
          .select("name slug sku stock price discountPrice")
          .lean()
      ])

      const [salesTotals] = salesRows
      const totalRevenue = roundCurrency(salesTotals?.total ?? 0)
      const paidOrders = salesTotals?.count ?? 0
      const averageTicket = paidOrders > 0 ? roundCurrency(totalRevenue / paidOrders) : 0

      // ordersByStatus siempre trae todos los estados, con 0 si no hay pedidos
      const ordersByStatus = ORDER_STATUSES.reduce<Record<OrderStatus, number>>(
        (acc, status) => {
          acc[status] = 0
          return acc
        },
        {} as Record<OrderStatus, number>
      )

      for (const row of statusRows) {
        if (row._id in ordersByStatus) {
          ordersByStatus[row._id] = row.count
        }
      }

      // salesByDay se completa con los días sin ventas en 0 para que la gráfica
      // del frontend tenga una serie continua
      const dailyByDate = new Map(dailyRows.map((row) => [row._id, row]))
      const salesByDay: Array<{ date: string; total: number; count: number }> = []

      for (let day = startOfUtcDay(from).getTime(); day <= to.getTime(); day += DAY_MS) {
        const date = new Date(day).toISOString().slice(0, 10)
        const row = dailyByDate.get(date)

        salesByDay.push({
          date,
          total: roundCurrency(row?.total ?? 0),
          count: row?.count ?? 0
        })
      }

      res.json({
        success: true,
        data: {
          range: {
            from: from.toISOString(),
            to: to.toISOString()
          },
          summary: {
            totalRevenue,
            paidOrders,
            averageTicket,
            totalUsers
          },
          ordersByStatus,
          salesByDay,
          topProducts: topRows.map((row) => ({
            productId: String(row._id),
            name: row.name,
            unitsSold: row.unitsSold,
            revenue: roundCurrency(row.revenue)
          })),
          lowStockProducts: lowStock.map((product) => ({
            id: String(product._id),
            name: product.name,
            slug: product.slug,
            sku: product.sku ?? null,
            stock: product.stock ?? 0,
            price: product.price ?? 0,
            discountPrice: product.discountPrice ?? null
          }))
        }
      })
    } catch (error) {
      next(error)
    }
  }
}

export default DashboardController

