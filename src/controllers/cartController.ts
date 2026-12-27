// Carrito de compras persistente (Fase 2 / Paso 2A)
//
// El carrito se identifica por el usuario del token (Authorization: Bearer) o,
// para invitados, por el header x-session-id. Las respuestas devuelven siempre el
// carrito completo ya populado con el subtotal y las advertencias al día.

import { NextFunction, Request, Response } from "express"
import { Types } from "mongoose"
import AppError from "../errors/AppError"
import Cart from "../model/CartModel"
import Product from "../model/ProductModel"
import {
  buildCartPayload,
  emptyCartPayload,
  findCart,
  getOrCreateCart,
  mergeGuestCart,
  requireCartOwner,
  resolveCartOwner
} from "../services/cartService"
import { assertValidObjectId } from "../utils/objectId"
import { computeFinalPrice } from "../utils/pricing"
import {
  addCartItemSchema,
  MAX_CART_QUANTITY,
  mergeCartSchema,
  updateCartItemSchema
} from "../validators/cartValidator"

// Solo los productos públicos se pueden agregar o modificar en el carrito
const findSellableProduct = (productId: string) => {
  return Product.findOne({ _id: productId, active: true, deletedAt: null })
    .select("_id price discountPrice stock")
    .lean()
}

const insufficientStock = (available: number, inCart = 0) => {
  if (available <= 0) {
    return AppError.conflict("El producto no tiene stock disponible")
  }

  return AppError.conflict(
    inCart > 0
      ? `Stock insuficiente: hay ${available} unidad(es) disponibles y ya tenés ${inCart} en el carrito`
      : `Stock insuficiente: hay ${available} unidad(es) disponibles`
  )
}

class cartController {
  // GET http://localhost:3000/cart
  // Carrito del usuario logueado (token) o del invitado (header x-session-id)
  static getCart = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const owner = resolveCartOwner(req)

      // Invitado que todavía no tiene sessionId: carrito vacío, sin crear nada
      if (!owner) {
        return res.json({ success: true, data: emptyCartPayload() })
      }

      const cart = await findCart(owner)

      if (!cart) {
        return res.json({ success: true, data: emptyCartPayload(owner) })
      }

      res.json({ success: true, data: await buildCartPayload(cart._id) })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/cart/items
  // body: { "productId": "...", "quantity": 2 } - agrega el producto o suma cantidad
  static addItem = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const owner = requireCartOwner(req)
      const { productId, quantity } = addCartItemSchema.parse(req.body ?? {})

      const product = await findSellableProduct(productId)

      if (!product) {
        throw AppError.notFound("Producto no encontrado")
      }

      const cart = await getOrCreateCart(owner)
      const existing = cart.items.find((item) => String(item.product) === productId)
      const currentQuantity = existing?.quantity ?? 0
      const newQuantity = currentQuantity + quantity

      if (newQuantity > product.stock) {
        throw insufficientStock(product.stock, existing ? currentQuantity : 0)
      }

      if (newQuantity > MAX_CART_QUANTITY) {
        throw AppError.conflict(`La cantidad máxima por producto es ${MAX_CART_QUANTITY}`)
      }

      if (existing) {
        // Ya estaba en el carrito: se suma la cantidad pedida
        existing.quantity = newQuantity
      } else {
        cart.items.push({
          product: new Types.ObjectId(productId),
          quantity,
          // Precio final (con oferta) que tenía el producto en este momento
          priceSnapshot: computeFinalPrice(product.price, product.discountPrice)
        })
      }

      await cart.save()

      res.json({ success: true, data: await buildCartPayload(cart._id) })
    } catch (error) {
      next(error)
    }
  }

  // PATCH http://localhost:3000/cart/items/:productId
  // body: { "quantity": 3 } - con quantity 0 el ítem se elimina del carrito
  static updateItemQuantity = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const owner = requireCartOwner(req)
      const productId = req.params.productId as string

      assertValidObjectId(productId, "ID de producto inválido")

      const { quantity } = updateCartItemSchema.parse(req.body ?? {})

      const cart = await findCart(owner)

      if (!cart) {
        throw AppError.notFound("El producto no está en el carrito")
      }

      const index = cart.items.findIndex((item) => String(item.product) === productId)

      if (index === -1) {
        throw AppError.notFound("El producto no está en el carrito")
      }

      // Cantidad 0 = sacar el producto del carrito
      if (quantity === 0) {
        cart.items.splice(index, 1)
        await cart.save()

        return res.json({ success: true, data: await buildCartPayload(cart._id) })
      }

      const product = await findSellableProduct(productId)

      if (!product) {
        throw AppError.notFound("Producto no encontrado")
      }

      if (quantity > product.stock) {
        throw insufficientStock(product.stock)
      }

      cart.items[index].quantity = quantity

      await cart.save()

      res.json({ success: true, data: await buildCartPayload(cart._id) })
    } catch (error) {
      next(error)
    }
  }

  // DELETE http://localhost:3000/cart/items/:productId
  // Quita un producto del carrito (idempotente: si no está, responde igual el carrito)
  static removeItem = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const owner = requireCartOwner(req)
      const productId = req.params.productId as string

      assertValidObjectId(productId, "ID de producto inválido")

      const cart = await findCart(owner)

      if (!cart) {
        return res.json({ success: true, data: emptyCartPayload(owner) })
      }

      const index = cart.items.findIndex((item) => String(item.product) === productId)

      if (index === -1) {
        return res.json({ success: true, data: await buildCartPayload(cart._id) })
      }

      cart.items.splice(index, 1)

      await cart.save()

      res.json({ success: true, data: await buildCartPayload(cart._id) })
    } catch (error) {
      next(error)
    }
  }

  // DELETE http://localhost:3000/cart
  // Vacía el carrito completo (el carrito del usuario/sesión sigue existiendo vacío)
  static clearCart = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const owner = requireCartOwner(req)

      const cart = await Cart.findOneAndUpdate(owner, { $set: { items: [] } }, { new: true })

      if (!cart) {
        return res.json({ success: true, data: emptyCartPayload(owner) })
      }

      res.json({ success: true, data: await buildCartPayload(cart._id) })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/cart/merge (usuario logueado)
  // body: { "sessionId": "..." } - pasa el carrito del invitado al del usuario y lo borra
  static mergeCart = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = req.user?.id

      if (!userId) {
        throw AppError.unauthorized("El token es requerido")
      }

      const { sessionId } = mergeCartSchema.parse(req.body ?? {})

      const { cart, merge } = await mergeGuestCart(new Types.ObjectId(userId), sessionId)

      res.json({
        success: true,
        data: await buildCartPayload(cart._id),
        merge
      })
    } catch (error) {
      next(error)
    }
  }
}

export default cartController
