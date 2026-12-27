// Lógica compartida del carrito de compras (Fase 2 / Paso 2A)
//
// El carrito puede ser de un usuario logueado (Cart.user) o de un invitado
// identificado por el header x-session-id (Cart.sessionId).
//
// Los ítems guardan una foto del precio (priceSnapshot) para poder advertir si
// el precio cambió, pero el subtotal siempre se calcula con el precio actual del
// producto: el carrito nunca cobra un precio viejo.

import { Request } from "express"
import { FilterQuery, HydratedDocument, Types } from "mongoose"
import AppError from "../errors/AppError"
import Icart from "../interfaces/Icart"
import { IPopulatedCategory, IProductImage } from "../interfaces/Iproduct"
import Cart from "../model/CartModel"
import Product from "../model/ProductModel"
import { computeFinalPrice } from "../utils/pricing"
import {
  CART_SESSION_ID_MESSAGE,
  cartSessionIdSchema,
  MAX_CART_QUANTITY
} from "../validators/cartValidator"

// Dueño del carrito: un usuario logueado o una sesión de invitado
export type CartOwner = { user: Types.ObjectId } | { sessionId: string }

export type CartDocument = HydratedDocument<Icart>

// Producto tal como sale populado dentro del carrito (con la categoría)
interface CartProductDoc {
  _id: Types.ObjectId
  name: string
  slug: string
  price: number
  discountPrice?: number | null
  stock: number
  active: boolean
  deletedAt?: Date | null
  category?: Types.ObjectId | IPopulatedCategory | null
  images?: IProductImage[]
  [key: string]: unknown
}

// Lo mínimo del producto que necesita el merge
interface MergeProductDoc {
  _id: Types.ObjectId
  name: string
  price: number
  discountPrice?: number | null
  stock: number
  active: boolean
  deletedAt?: Date | null
}

export type CartWarningType = "PRICE_CHANGED" | "INSUFFICIENT_STOCK" | "PRODUCT_UNAVAILABLE"

export interface CartWarning {
  type: CartWarningType
  productId: string
  name: string | null
  message: string
  previousPrice?: number
  currentPrice?: number
  requestedQuantity?: number
  availableStock?: number
}

// Ítem comprable del carrito: el precio y el total van calculados al momento
export interface CartItemPayload {
  productId: string
  product: CartProductDoc
  quantity: number
  priceSnapshot: number
  currentPrice: number
  lineTotal: number
  priceChanged: boolean
  availableStock: number
}

// Ítem que quedó en el carrito pero ya no se puede comprar (producto inactivo,
// con soft delete o borrado). No suma al subtotal.
export interface UnavailableCartItemPayload {
  productId: string
  product: CartProductDoc | null
  quantity: number
  priceSnapshot: number
}

export interface CartPayload {
  cartId: string | null
  userId: string | null
  sessionId: string | null
  items: CartItemPayload[]
  unavailableItems: UnavailableCartItemPayload[]
  subtotal: number
  totalQuantity: number
  warnings: CartWarning[]
  createdAt?: Date
  updatedAt?: Date
}

export interface MergeSkippedItem {
  productId: string
  name: string | null
  reason: "PRODUCT_UNAVAILABLE" | "INSUFFICIENT_STOCK"
}

export interface MergeResult {
  merged: number
  skipped: number
  skippedItems: MergeSkippedItem[]
}

// Carrito vacío: se devuelve cuando el invitado todavía no tiene carrito guardado
export const emptyCartPayload = (owner?: CartOwner | null): CartPayload => ({
  cartId: null,
  userId: owner && "user" in owner ? String(owner.user) : null,
  sessionId: owner && "sessionId" in owner ? owner.sessionId : null,
  items: [],
  unavailableItems: [],
  subtotal: 0,
  totalQuantity: 0,
  warnings: []
})

// ¿De quién es el carrito de esta request? El token manda (optionalUserMiddleware
// ya lo validó) y, si no hay usuario, se usa el header x-session-id del invitado.
// Devuelve null cuando no vino ninguno de los dos.
export const resolveCartOwner = (req: Request): CartOwner | null => {
  if (req.user?.id) {
    return { user: new Types.ObjectId(req.user.id) }
  }

  const header = req.headers["x-session-id"]
  const raw = Array.isArray(header) ? header[0] : header

  if (raw === undefined || raw.trim() === "") return null

  const parsed = cartSessionIdSchema.safeParse(raw)

  if (!parsed.success) {
    throw AppError.badRequest(CART_SESSION_ID_MESSAGE)
  }

  return { sessionId: parsed.data }
}

// Los endpoints que escriben necesitan saber de quién es el carrito
export const requireCartOwner = (req: Request): CartOwner => {
  const owner = resolveCartOwner(req)

  if (!owner) {
    throw AppError.badRequest(
      "Falta el header x-session-id (o un token de usuario) para identificar el carrito"
    )
  }

  return owner
}

export const findCart = (owner: CartOwner): Promise<CartDocument | null> => {
  return Cart.findOne(owner as FilterQuery<Icart>)
}

// Devuelve el carrito del dueño y, si todavía no existe, lo crea vacío.
// El upsert es atómico: dos requests simultáneos no crean dos carritos.
export const getOrCreateCart = async (owner: CartOwner): Promise<CartDocument> => {
  const filter = owner as FilterQuery<Icart>

  try {
    const cart = await Cart.findOneAndUpdate(
      filter,
      { $setOnInsert: { ...owner, items: [] } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    )

    if (!cart) {
      throw AppError.unavailable("No se pudo obtener el carrito")
    }

    return cart
  } catch (error) {
    // Si dos pedidos intentan crear el mismo carrito a la vez, el índice único
    // corta uno de los dos: se recupera el que ya quedó guardado
    if ((error as { code?: number }).code === 11000) {
      const existing = await Cart.findOne(filter)

      if (existing) return existing
    }

    throw error
  }
}

// Un producto está a la venta si está activo y no tiene soft delete
const isProductAvailable = (product: { active?: boolean; deletedAt?: Date | null }): boolean => {
  return product.active === true && !product.deletedAt
}

// Arma la respuesta del carrito: productos populados, subtotal con los precios
// actuales, ítems que ya no se pueden comprar y las advertencias
export const buildCartPayload = async (cartId: Types.ObjectId | string): Promise<CartPayload> => {
  const cart = await Cart.findById(cartId).lean()

  if (!cart) {
    throw AppError.notFound("Carrito no encontrado")
  }

  const items = cart.items ?? []

  const products = (await Product.find({ _id: { $in: items.map((item) => item.product) } })
    .populate({ path: "category", select: "name slug" })
    .lean()) as unknown as CartProductDoc[]

  const productsById = new Map(products.map((product) => [String(product._id), product]))

  const payloadItems: CartItemPayload[] = []
  const unavailableItems: UnavailableCartItemPayload[] = []
  const warnings: CartWarning[] = []
  let subtotal = 0
  let totalQuantity = 0

  for (const item of items) {
    const productId = String(item.product)
    const product = productsById.get(productId) ?? null

    // Producto borrado físicamente (o que nunca existió)
    if (!product) {
      unavailableItems.push({
        productId,
        product: null,
        quantity: item.quantity,
        priceSnapshot: item.priceSnapshot
      })
      warnings.push({
        type: "PRODUCT_UNAVAILABLE",
        productId,
        name: null,
        message: "Un producto del carrito ya no existe y no se sumó al subtotal"
      })
      continue
    }

    // Producto inactivo o con soft delete: queda listado pero no se puede comprar
    if (!isProductAvailable(product)) {
      unavailableItems.push({
        productId,
        product,
        quantity: item.quantity,
        priceSnapshot: item.priceSnapshot
      })
      warnings.push({
        type: "PRODUCT_UNAVAILABLE",
        productId,
        name: product.name,
        message: `"${product.name}" ya no está disponible y no se sumó al subtotal`
      })
      continue
    }

    const currentPrice = computeFinalPrice(product.price, product.discountPrice)
    const priceChanged = currentPrice !== item.priceSnapshot
    const availableStock = product.stock

    if (priceChanged) {
      warnings.push({
        type: "PRICE_CHANGED",
        productId,
        name: product.name,
        previousPrice: item.priceSnapshot,
        currentPrice,
        message: `El precio de "${product.name}" cambió de ${item.priceSnapshot} a ${currentPrice}`
      })
    }

    if (availableStock < item.quantity) {
      warnings.push({
        type: "INSUFFICIENT_STOCK",
        productId,
        name: product.name,
        requestedQuantity: item.quantity,
        availableStock,
        message:
          availableStock === 0
            ? `"${product.name}" quedó sin stock`
            : `"${product.name}" tiene ${availableStock} unidad(es) disponibles y tenés ${item.quantity} en el carrito`
      })
    }

    payloadItems.push({
      productId,
      product,
      quantity: item.quantity,
      priceSnapshot: item.priceSnapshot,
      currentPrice,
      lineTotal: currentPrice * item.quantity,
      priceChanged,
      availableStock
    })

    subtotal += currentPrice * item.quantity
    totalQuantity += item.quantity
  }

  return {
    cartId: String(cart._id),
    userId: cart.user ? String(cart.user) : null,
    sessionId: cart.sessionId ?? null,
    items: payloadItems,
    unavailableItems,
    subtotal: Math.round(subtotal * 100) / 100,
    totalQuantity,
    warnings,
    createdAt: cart.createdAt,
    updatedAt: cart.updatedAt
  }
}

// Fusiona el carrito de invitado con el del usuario logueado (POST /cart/merge).
// Por cada producto se suman las cantidades sin pasar el stock disponible ni el
// tope por producto. Los productos que ya no se pueden comprar se informan en
// `skippedItems`. Al terminar, el carrito invitado se elimina.
export const mergeGuestCart = async (
  userId: Types.ObjectId,
  sessionId: string
): Promise<{ cart: CartDocument; merge: MergeResult }> => {
  const cart = await getOrCreateCart({ user: userId })
  const merge: MergeResult = { merged: 0, skipped: 0, skippedItems: [] }

  const guestCart = await Cart.findOne({ sessionId }).lean()

  if (!guestCart) {
    return { cart, merge }
  }

  const guestItems = guestCart.items ?? []

  const products = (await Product.find({ _id: { $in: guestItems.map((item) => item.product) } })
    .select("_id name price discountPrice stock active deletedAt")
    .lean()) as unknown as MergeProductDoc[]

  const productsById = new Map(products.map((product) => [String(product._id), product]))

  for (const guestItem of guestItems) {
    const productId = String(guestItem.product)
    const product = productsById.get(productId)
    const name = product?.name ?? null

    if (!product || !isProductAvailable(product)) {
      merge.skipped++
      merge.skippedItems.push({ productId, name, reason: "PRODUCT_UNAVAILABLE" })
      continue
    }

    const existing = cart.items.find((item) => String(item.product) === productId)
    const currentQuantity = existing?.quantity ?? 0
    // La cantidad final nunca supera el stock disponible ni el tope por producto
    const targetQuantity = Math.min(
      currentQuantity + guestItem.quantity,
      product.stock,
      MAX_CART_QUANTITY
    )

    // Si no entra ni una unidad más (sin stock o tope alcanzado) no se toca el ítem
    if (targetQuantity <= currentQuantity) {
      merge.skipped++
      merge.skippedItems.push({ productId, name, reason: "INSUFFICIENT_STOCK" })
      continue
    }

    if (existing) {
      existing.quantity = targetQuantity
    } else {
      cart.items.push({
        product: new Types.ObjectId(productId),
        quantity: targetQuantity,
        priceSnapshot: computeFinalPrice(product.price, product.discountPrice)
      })
    }

    merge.merged++
  }

  await cart.save()
  // El carrito del invitado se borra: ya se pasó (o se descartó) todo su contenido
  await Cart.deleteOne({ _id: guestCart._id })

  return { cart, merge }
}
