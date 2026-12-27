// Lógica de las órdenes de compra (Fase 2 / Paso 2B)
//
// Una orden nace del carrito activo del usuario logueado o del invitado
// (header x-session-id). Al crearla se guarda una foto inmutable de cada
// producto (nombre, precio final e imagen del momento), se descuenta el stock
// de forma atómica y se vacía el carrito. Si después la orden se cancela desde
// un estado activo, el stock de los ítems se reintegra automáticamente.
//
// Fase 3 / Etapa 3B: el checkout acepta un cupón opcional (`couponCode`). El
// cupón se revalida contra la base, su uso se reserva de forma atómica y el
// descuento queda guardado en la orden. Si la orden no se puede crear, o si
// después se cancela, el uso reservado se devuelve.

import { FilterQuery, HydratedDocument, Types } from "mongoose"
import env from "../config/env"
import AppError from "../errors/AppError"
import Icart, { ICartItem } from "../interfaces/Icart"
import Iorder, { IOrderItem } from "../interfaces/Iorder"
import { IProductImage } from "../interfaces/Iproduct"
import Cart from "../model/CartModel"
import Counter from "../model/CounterModel"
import Order from "../model/OrderModel"
import Product from "../model/ProductModel"
import { computeFinalPrice } from "../utils/pricing"
import { CreateOrderInput, UpdateOrderStatusInput } from "../validators/orderValidator"
import { CartOwner } from "./cartService"
import {
  findCouponByCode,
  releaseCouponUse,
  reserveCouponUse,
  resolveCouponForSubtotal
} from "./couponService"

export type OrderDocument = HydratedDocument<Iorder>

// Lo mínimo del producto que se necesita para validar stock y armar el snapshot
interface OrderProductDoc {
  _id: Types.ObjectId
  name: string
  price: number
  discountPrice?: number | null
  stock: number
  active: boolean
  deletedAt?: Date | null
  images?: IProductImage[]
}

// Ajuste de stock aplicado (o pendiente de revertir): solo id y cantidad
interface StockAdjustment {
  productId: Types.ObjectId
  quantity: number
}

// Importe con 2 decimales: evita los arrastres de coma flotante en las sumas
export const roundMoney = (value: number): number => Math.round(value * 100) / 100

// Costo de envío: gratis desde FREE_SHIPPING_THRESHOLD (0 = siempre gratis).
// Si el envío es gratis la orden guarda shippingCost 0, así el precio cobrado
// queda en el documento y no depende de la configuración del momento.
export const computeShippingCost = (subtotal: number): number => {
  if (env.FREE_SHIPPING_THRESHOLD <= 0 || subtotal >= env.FREE_SHIPPING_THRESHOLD) return 0

  return roundMoney(env.SHIPPING_FLAT_COST)
}

// Contador atómico por año: ORD-2026-0001, ORD-2026-0002, ...
// Dos pedidos simultáneos sobre el mismo contador reciben números distintos.
export const generateOrderNumber = async (date: Date = new Date()): Promise<string> => {
  const year = date.getFullYear()
  const name = `order-${year}`

  const next = () =>
    Counter.findOneAndUpdate(
      { name },
      { $inc: { seq: 1 } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    )

  try {
    const counter = await next()

    if (!counter) {
      throw AppError.unavailable("No se pudo generar el número de orden")
    }

    return `ORD-${year}-${String(counter.seq).padStart(4, "0")}`
  } catch (error) {
    // Con dos requests simultáneos el primer upsert de un año nuevo puede chocar
    // con el índice único: se reintenta y ya encuentra el contador creado
    if ((error as { code?: number }).code === 11000) {
      const counter = await next()

      if (counter) {
        return `ORD-${year}-${String(counter.seq).padStart(4, "0")}`
      }
    }

    throw error
  }
}

// Imagen principal: la de menor "order" (mismo criterio que /products/suggestions)
const mainImageUrl = (images?: IProductImage[] | null): string | null => {
  const sorted = [...(images ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))

  return sorted[0]?.url ?? null
}

// Valida stock y disponibilidad de TODO el carrito y arma el snapshot inmutable
// de los ítems. Si un producto no se puede comprar, la orden no se crea y se
// devuelve un 409 con el motivo (no se descarta el ítem en silencio).
export const buildOrderItems = async (cartItems: ICartItem[]): Promise<IOrderItem[]> => {
  // Las cantidades se agrupan por producto por si el carrito tuviera repetidos
  const quantities = new Map<string, number>()

  for (const item of cartItems) {
    const key = String(item.product)
    quantities.set(key, (quantities.get(key) ?? 0) + item.quantity)
  }

  const products = (await Product.find({ _id: { $in: [...quantities.keys()] } })
    .select("_id name price discountPrice stock active deletedAt images")
    .lean()) as unknown as OrderProductDoc[]

  const productsById = new Map(products.map((product) => [String(product._id), product]))
  const items: IOrderItem[] = []

  for (const [productId, quantity] of quantities) {
    const product = productsById.get(productId)

    // Producto borrado, inactivo o con soft delete
    if (!product || product.active !== true || product.deletedAt) {
      throw AppError.conflict(
        product
          ? `"${product.name}" ya no está disponible. Quitalo del carrito para confirmar la compra`
          : "Un producto del carrito ya no está disponible. Quitalo para confirmar la compra"
      )
    }

    if (product.stock < quantity) {
      throw AppError.conflict(
        product.stock <= 0
          ? `"${product.name}" quedó sin stock`
          : `Stock insuficiente para "${product.name}": hay ${product.stock} unidad(es) disponibles y la compra pide ${quantity}`
      )
    }

    items.push({
      productId: product._id,
      name: product.name,
      // Precio final (con oferta) del momento de la compra
      price: computeFinalPrice(product.price, product.discountPrice),
      quantity,
      image: mainImageUrl(product.images)
    })
  }

  return items
}

// Descuenta el stock de cada producto con un findOneAndUpdate condicional: el
// filtro `stock: { $gte: quantity }` hace la operación atómica en Mongo, así dos
// compras simultáneas de la última unidad no la venden dos veces. Si un producto
// falla, se revierte lo ya descontado antes de cortar.
const discountStock = async (items: IOrderItem[]): Promise<void> => {
  const applied: StockAdjustment[] = []

  const rollback = async (): Promise<void> => {
    await Promise.all(
      applied.map((adjustment) =>
        Product.updateOne({ _id: adjustment.productId }, { $inc: { stock: adjustment.quantity } })
      )
    )
  }

  for (const item of items) {
    const updated = await Product.findOneAndUpdate(
      {
        _id: item.productId,
        active: true,
        deletedAt: null,
        stock: { $gte: item.quantity }
      },
      { $inc: { stock: -item.quantity } },
      { new: true }
    )
      .select("_id")
      .lean()

    if (!updated) {
      // Se devuelve el stock de todo lo que se alcanzó a descontar en esta orden
      try {
        await rollback()
      } catch (rollbackError) {
        console.error("❌ No se pudo revertir el stock descontado:", rollbackError)
      }

      const current = await Product.findById(item.productId)
        .select("name stock active deletedAt")
        .lean()

      // Se explica el motivo real: ya no está a la venta o se quedó sin stock
      if (!current || current.active !== true || current.deletedAt) {
        throw AppError.conflict(`"${item.name}" ya no está disponible. La orden no se pudo confirmar`)
      }

      throw AppError.conflict(
        current.stock <= 0
          ? `"${current.name}" quedó sin stock. La orden no se pudo confirmar`
          : `Stock insuficiente para "${current.name}": quedaron ${current.stock} unidad(es) disponibles y la orden pide ${item.quantity}`
      )
    }

    applied.push({ productId: item.productId, quantity: item.quantity })
  }
}

// Reintegra el stock de los ítems de una orden cancelada. Si un producto fue
// borrado definitivamente el update no matchea nada y no rompe el reintegro.
const restoreStock = async (
  items: Array<{ productId: Types.ObjectId; quantity: number }>
): Promise<void> => {
  await Promise.all(
    items.map((item) =>
      Product.updateOne({ _id: item.productId }, { $inc: { stock: item.quantity } })
    )
  )
}

// POST /orders: arma la orden desde el carrito activo del usuario o del invitado.
// 1) valida stock y disponibilidad de todos los ítems, 2) calcula envío y total,
// 3) reserva el uso del cupón si vino uno, 4) toma el carrito de forma atómica
// (lo vacía), 5) crea la orden, 6) descuenta el stock y, si algo falla, revierte
// stock, orden, carrito y cupón.
export const createOrder = async (
  owner: CartOwner,
  userId: string | null,
  input: CreateOrderInput
): Promise<OrderDocument> => {
  const cart = await Cart.findOne(owner as FilterQuery<Icart>)
  const cartItems = cart?.items ?? []

  if (!cart || cartItems.length === 0) {
    throw AppError.badRequest("El carrito está vacío: agregá productos antes de confirmar la compra")
  }

  const items = await buildOrderItems(cartItems)
  const subtotal = roundMoney(items.reduce((acc, item) => acc + item.price * item.quantity, 0))
  const shippingCost = computeShippingCost(subtotal)

  // Cupón del checkout (opcional): se revalida contra la base y, si sirve, se
  // reserva un uso. Un cupón inválido corta acá con 400 y la orden no se crea.
  const appliedCoupon = input.couponCode
    ? await resolveCouponForSubtotal(input.couponCode, subtotal)
    : null
  const discount = appliedCoupon?.discount ?? 0
  const couponCode = appliedCoupon?.coupon.code ?? null
  const total = roundMoney(subtotal - discount + shippingCost)

  if (appliedCoupon && !(await reserveCouponUse(appliedCoupon.coupon._id))) {
    throw AppError.badRequest(
      "El cupón ya no está disponible: alcanzó el máximo de usos o dejó de estar vigente"
    )
  }

  // Rollback del uso del cupón: si el pedido no se concreta, el cupón vuelve a
  // quedar con un uso menos (un error acá no tapa el error original)
  const releaseCoupon = async (): Promise<void> => {
    if (!appliedCoupon) return

    try {
      await releaseCouponUse(appliedCoupon.coupon._id)
    } catch (rollbackError) {
      console.error("❌ No se pudo devolver el uso del cupón:", rollbackError)
    }
  }

  // Copia de los ítems del carrito: permite devolver el carrito a su estado si
  // la orden no se puede completar
  const claimedItems = cartItems.map((item) => ({
    product: item.product,
    quantity: item.quantity,
    priceSnapshot: item.priceSnapshot
  }))

  // El carrito se vacía con un update condicional: si dos POST /orders llegan a
  // la vez con el mismo carrito, solo uno se queda con los ítems (el otro sigue
  // de largo y recibe un 409 en lugar de duplicar la orden)
  const claimed = await Cart.findOneAndUpdate(
    { ...(owner as FilterQuery<Icart>), "items.0": { $exists: true } } as FilterQuery<Icart>,
    { $set: { items: [] } },
    { new: false }
  )

  if (!claimed) {
    await releaseCoupon()
    throw AppError.conflict("El carrito se modificó mientras se procesaba la orden, intentá de nuevo")
  }

  const restoreCart = async (): Promise<void> => {
    await Cart.updateOne({ _id: cart._id }, { $set: { items: claimedItems } })
  }

  let order: OrderDocument

  try {
    const orderNumber = await generateOrderNumber()

    order = await Order.create({
      orderNumber,
      user: userId ? new Types.ObjectId(userId) : null,
      buyer: input.buyer,
      shippingAddress: input.shippingAddress,
      items,
      subtotal,
      discount,
      shippingCost,
      total,
      status: "pending",
      paymentMethod: input.paymentMethod,
      paymentId: input.paymentId ?? null,
      couponCode,
      history: [
        {
          status: "pending",
          date: new Date(),
          note: couponCode ? `Orden creada con el cupón ${couponCode}` : "Orden creada"
        }
      ]
    })
  } catch (error) {
    await restoreCart()
    await releaseCoupon()
    throw error
  }

  try {
    // discountStock revierte lo descontado si un producto falla en el medio; acá
    // se borra la orden recién creada y se devuelven los ítems al carrito
    await discountStock(items)
  } catch (error) {
    await Order.deleteOne({ _id: order._id })
    await restoreCart()
    await releaseCoupon()
    throw error
  }

  return order
}

// PATCH /orders/:id/status: cambia el estado, agrega la entrada al historial y
// reintegra el stock cuando la orden pasa a "cancelled" desde un estado activo.
export const changeOrderStatus = async (
  orderId: string,
  input: UpdateOrderStatusInput
): Promise<OrderDocument> => {
  const order = await Order.findById(orderId)

  if (!order) {
    throw AppError.notFound("Orden no encontrada")
  }

  const currentStatus = order.status

  // Una orden cancelada ya devolvió el stock: no se reactiva ni se cancela dos veces
  if (currentStatus === "cancelled") {
    throw AppError.conflict(`La orden ${order.orderNumber} está cancelada y no puede cambiar de estado`)
  }

  if (currentStatus === input.status) {
    throw AppError.conflict(`La orden ${order.orderNumber} ya está en estado "${input.status}"`)
  }

  const restoringStock = input.status === "cancelled"
  const note = input.note ?? (restoringStock ? "Orden cancelada: stock reintegrado" : "")

  // Un pedido cancelado devuelve el stock y también el uso del cupón que reservó
  // su checkout (la orden guarda el código como texto, así que se busca por código)
  const releaseOrderCoupon = async (): Promise<void> => {
    if (!order.couponCode) return

    const coupon = await findCouponByCode(order.couponCode)

    if (coupon) {
      await releaseCouponUse(coupon._id)
    }
  }

  // Update condicional sobre el estado leído: si otro admin lo cambió en el
  // medio, la operación no aplica y el stock no se reintegra dos veces
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: currentStatus },
    {
      $set: { status: input.status },
      $push: { history: { status: input.status, date: new Date(), note } }
    },
    { new: true }
  )

  if (!updated) {
    throw AppError.conflict("La orden cambió de estado mientras se procesaba la solicitud, intentá de nuevo")
  }

  if (restoringStock) {
    try {
      await restoreStock(order.items)
      await releaseOrderCoupon()
    } catch (error) {
      // Si el reintegro falla se revierte el estado para no dejar la orden
      // cancelada con el stock sin devolver
      await Order.updateOne(
        { _id: order._id, status: "cancelled" },
        { $set: { status: currentStatus }, $pop: { history: 1 } }
      )

      throw error
    }
  }

  return updated
}
