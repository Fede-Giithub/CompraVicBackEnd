// Órdenes de compra (Fase 2 / Paso 2B)
//
// POST /orders toma el carrito activo (del usuario del token o del invitado por
// el header x-session-id), valida el stock, calcula el envío, crea la orden,
// descuenta el stock de forma atómica y vacía el carrito.
// El detalle solo lo ve el dueño de la orden o un admin; el listado completo y
// el cambio de estado son exclusivos del panel (requireRole("admin")).

import { NextFunction, Request, Response } from "express"
import { FilterQuery } from "mongoose"
import AppError from "../errors/AppError"
import Iorder from "../interfaces/Iorder"
import Order from "../model/OrderModel"
import { requireCartOwner } from "../services/cartService"
import { changeOrderStatus, createOrder } from "../services/orderService"
import { cleanQuery } from "../utils/cleanQuery"
import { assertValidObjectId } from "../utils/objectId"
import {
  adminOrdersQuerySchema,
  createOrderSchema,
  myOrdersQuerySchema,
  updateOrderStatusSchema
} from "../validators/orderValidator"

class orderController {
  // POST http://localhost:3000/orders
  // body: { buyer, shippingAddress, paymentMethod, paymentId?, couponCode? }
  // El carrito se identifica con el token (usuario) o con x-session-id (invitado)
  static createOrder = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const owner = requireCartOwner(req)
      const input = createOrderSchema.parse(req.body ?? {})

      const order = await createOrder(owner, req.user?.id ?? null, input)

      res.status(201).json({ success: true, data: order })
    } catch (error) {
      next(error)
    }
  }

  // GET http://localhost:3000/orders/my?page=&limit=
  // Órdenes del usuario logueado, de la más nueva a la más vieja
  static getMyOrders = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = req.user?.id

      if (!userId) {
        throw AppError.unauthorized("El token es requerido")
      }

      const { page, limit } = myOrdersQuerySchema.parse(cleanQuery(req.query))
      const filter: FilterQuery<Iorder> = { user: userId }
      const skip = (page - 1) * limit

      const [orders, total] = await Promise.all([
        Order.find(filter)
          // El _id desempata para que la paginación sea estable
          .sort({ createdAt: -1, _id: 1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        Order.countDocuments(filter)
      ])

      res.json({
        success: true,
        data: orders,
        meta: { page, limit, total, pages: Math.ceil(total / limit) }
      })
    } catch (error) {
      next(error)
    }
  }

  // GET http://localhost:3000/orders/:id
  // Detalle de una orden: solo el dueño o un admin
  static getOrderById = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = req.user?.id

      if (!userId) {
        throw AppError.unauthorized("El token es requerido")
      }

      const orderId = req.params.id as string

      assertValidObjectId(orderId, "ID de orden inválido")

      const order = await Order.findById(orderId).lean()

      if (!order) {
        throw AppError.notFound("Orden no encontrada")
      }

      const isOwner = Boolean(order.user) && String(order.user) === userId

      // Las órdenes de invitado (user: null) solo las puede ver un admin
      if (!isOwner && req.user?.role !== "admin") {
        throw AppError.forbidden("No tenés permisos para ver esta orden")
      }

      res.json({ success: true, data: order })
    } catch (error) {
      next(error)
    }
  }

  // GET http://localhost:3000/orders?status=&page=&limit= (admin)
  // Listado completo de órdenes con filtro opcional por estado
  static listOrders = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const { status, page, limit } = adminOrdersQuerySchema.parse(cleanQuery(req.query))
      const filter: FilterQuery<Iorder> = {}

      if (status) {
        filter.status = status
      }

      const skip = (page - 1) * limit

      const [orders, total] = await Promise.all([
        Order.find(filter)
          .sort({ createdAt: -1, _id: 1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        Order.countDocuments(filter)
      ])

      res.json({
        success: true,
        data: orders,
        meta: { page, limit, total, pages: Math.ceil(total / limit) }
      })
    } catch (error) {
      next(error)
    }
  }

  // PATCH http://localhost:3000/orders/:id/status (admin)
  // body: { status, note? } - si pasa a "cancelled" se reintegra el stock
  static updateOrderStatus = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const orderId = req.params.id as string

      assertValidObjectId(orderId, "ID de orden inválido")

      // Se valida antes de tocar la base para responder 400 y no 500
      const { status, note } = updateOrderStatusSchema.parse(req.body ?? {})

      const order = await changeOrderStatus(orderId, { status, note })

      res.json({ success: true, data: order })
    } catch (error) {
      next(error)
    }
  }
}

export default orderController
