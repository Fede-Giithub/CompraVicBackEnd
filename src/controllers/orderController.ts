import { NextFunction, Request, Response } from "express"
import { Types } from "mongoose"
import AppError from "../errors/AppError"
import Iproduct from "../interfaces/Iproduct"
import { IOrderProduct } from "../interfaces/Iorder"
import Order from "../model/OrderModel"
import Product from "../model/ProductModel"
import {
  CouponDoc,
  releaseCouponUse,
  reserveCouponUse,
  resolveCouponForSubtotal
} from "../services/couponService"
import { cleanQuery } from "../utils/cleanQuery"
import { roundCurrency } from "../utils/pricing"
import { sanitizeOrder } from "../utils/sanitizeOrder"
import { createOrderSchema, myOrdersQuerySchema } from "../validators/orderValidator"

// El id del usuario logueado lo pone userMiddleware; si falta, algo se montó mal
const requireUserId = (req: Request): string => {
  if (!req.user) {
    throw AppError.unauthorized("El token es requerido")
  }

  return req.user.id
}

// Precio unitario que se cobra: el de oferta si existe y es menor al de lista
const unitPriceOf = (product: Pick<Iproduct, "price" | "discountPrice">): number => {
  const discountPrice = product.discountPrice ?? null

  if (discountPrice !== null && discountPrice >= 0 && discountPrice < product.price) {
    return discountPrice
  }

  return product.price
}

class OrderController {
  // POST http://localhost:3000/orders (usuario logueado)
  // body: { products: [{ productId, quantity }], couponCode? }
  // Los precios, el stock y el cupón se validan siempre contra la base: el cliente
  // solo manda qué productos y cuántas unidades quiere.
  static createOrder = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = requireUserId(req)
      const { products: requested, couponCode } = createOrderSchema.parse(req.body ?? {})

      // Si el mismo producto viene repetido se suma la cantidad: el pedido tiene
      // una sola línea por producto
      const quantities = new Map<string, number>()

      for (const item of requested) {
        quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity)
      }

      const productIds = [...quantities.keys()]
      const products = await Product.find({ _id: { $in: productIds }, active: true, deletedAt: null })
        .select("name price discountPrice stock")
        .lean()

      const productsById = new Map(products.map((product) => [String(product._id), product]))
      const items: IOrderProduct[] = []

      for (const [productId, quantity] of quantities) {
        const product = productsById.get(productId)

        // También cubre productos inexistentes, inactivos o con soft delete
        if (!product) {
          throw AppError.badRequest("Uno de los productos del pedido ya no está disponible")
        }

        if ((product.stock ?? 0) < quantity) {
          throw AppError.badRequest(
            `No hay stock suficiente de "${product.name}" (disponible: ${product.stock ?? 0})`
          )
        }

        const price = unitPriceOf(product)

        items.push({
          product: product._id,
          name: product.name,
          price,
          quantity,
          subtotal: roundCurrency(price * quantity)
        })
      }

      const subtotal = roundCurrency(items.reduce((acc, item) => acc + item.subtotal, 0))

      // El cupón se revalida del lado del servidor: puede haber vencido o agotarse
      // entre que el carrito lo validó y el usuario confirmó la compra
      let coupon: CouponDoc | null = null
      let discount = 0

      if (couponCode) {
        const applied = await resolveCouponForSubtotal(couponCode, subtotal)

        coupon = applied.coupon
        discount = applied.discount
      }

      // Reserva atómica del uso del cupón: si otro pedido lo agotó en el medio,
      // el filtro de reserveCouponUse no encuentra el documento y se corta acá
      if (coupon && !(await reserveCouponUse(coupon._id))) {
        throw AppError.badRequest("El cupón ya no está disponible")
      }

      // El stock se descuenta con un filtro condicional por producto: si dos compras
      // simultáneas pelean por la última unidad, solo una lo encuentra
      const decremented: Array<{ product: Types.ObjectId; quantity: number }> = []

      try {
        for (const item of items) {
          const updated = await Product.findOneAndUpdate(
            { _id: item.product, active: true, deletedAt: null, stock: { $gte: item.quantity } },
            { $inc: { stock: -item.quantity } },
            { new: true }
          )
            .select("_id")
            .lean()

          if (!updated) {
            throw AppError.badRequest(`No hay stock suficiente de "${item.name}"`)
          }

          decremented.push({ product: item.product, quantity: item.quantity })
        }

        const order = await Order.create({
          user: new Types.ObjectId(userId),
          products: items,
          subtotal,
          discount,
          total: roundCurrency(subtotal - discount),
          couponCode: coupon?.code ?? null,
          status: "pending"
        })

        res.status(201).json({
          success: true,
          message: "Pedido creado correctamente",
          data: sanitizeOrder(order)
        })
      } catch (error) {
        // Rollback: se devuelve el stock ya descontado y el uso reservado del cupón
        for (const item of decremented) {
          await Product.updateOne({ _id: item.product }, { $inc: { stock: item.quantity } })
        }

        if (coupon) {
          await releaseCouponUse(coupon._id)
        }

        throw error
      }
    } catch (error) {
      next(error)
    }
  }

  // GET http://localhost:3000/orders/my?page=&limit= (usuario logueado)
  // Historial de pedidos del usuario, del más nuevo al más viejo
  static getMyOrders = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = requireUserId(req)
      const { page, limit } = myOrdersQuerySchema.parse(cleanQuery(req.query))
      const filter = { user: new Types.ObjectId(userId) }
      const skip = (page - 1) * limit

      const [orders, total] = await Promise.all([
        Order.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        Order.countDocuments(filter)
      ])

      res.json({
        success: true,
        data: orders.map(sanitizeOrder),
        meta: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit)
        }
      })
    } catch (error) {
      next(error)
    }
  }
}

export default OrderController
