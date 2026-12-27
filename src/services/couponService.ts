// Reglas de negocio de los cupones (Fase 3 / Etapa 3B)
//
// Acá vive la validación que comparten el endpoint público POST /coupons/validate
// y el checkout (POST /orders): cuándo un cupón sirve y cuánto descuenta.
// La reserva del uso (usedCount) es atómica para que dos compras simultáneas no
// puedan pasarse del tope de usos.

import { Types } from "mongoose"
import AppError from "../errors/AppError"
import Icoupon from "../interfaces/Icoupon"
import Coupon from "../model/CouponModel"
import { roundCurrency } from "../utils/pricing"

export type CouponDoc = Icoupon & { _id: Types.ObjectId }

// El código se guarda siempre en mayúsculas: "verano10" y "VERANO10" son el mismo
export const normalizeCouponCode = (code: string): string => code.trim().toUpperCase()

// Devuelve el motivo por el que el cupón NO se puede usar, o null si sirve.
// El orden de los chequeos define el mensaje que ve el usuario.
export const getCouponIssue = (
  coupon: Icoupon,
  subtotal: number,
  now: Date = new Date()
): string | null => {
  if (!coupon.active) {
    return "El cupón no está activo"
  }

  if (coupon.validFrom && now < new Date(coupon.validFrom)) {
    return "El cupón todavía no está vigente"
  }

  if (coupon.validTo && now > new Date(coupon.validTo)) {
    return "El cupón está vencido"
  }

  // maxUses null/undefined = sin tope de usos
  const maxUses = coupon.maxUses ?? null

  if (maxUses !== null && (coupon.usedCount ?? 0) >= maxUses) {
    return "El cupón alcanzó el máximo de usos"
  }

  const minPurchase = coupon.minPurchase ?? 0

  if (subtotal < minPurchase) {
    return `El cupón requiere una compra mínima de $${minPurchase}`
  }

  return null
}

// Monto a descontar: nunca negativo, nunca mayor al subtotal (el total no puede
// quedar por debajo de 0)
export const computeCouponDiscount = (coupon: Icoupon, subtotal: number): number => {
  if (subtotal <= 0) return 0

  const raw = coupon.type === "percent" ? (subtotal * coupon.value) / 100 : coupon.value

  return roundCurrency(Math.min(Math.max(raw, 0), subtotal))
}

// Los cupones se buscan por código exacto (sin distinguir mayúsculas)
export const findCouponByCode = (code: string): Promise<CouponDoc | null> =>
  Coupon.findOne({ code: normalizeCouponCode(code) }).lean() as Promise<CouponDoc | null>

export interface AppliedCoupon {
  coupon: CouponDoc
  discount: number
  total: number
}

// Valida un cupón para un subtotal y devuelve el descuento a aplicar.
// Lanza AppError 400 con el motivo si no sirve: lo usa POST /orders, donde no
// se puede seguir con una orden "a medias".
export const resolveCouponForSubtotal = async (
  code: string,
  subtotal: number
): Promise<AppliedCoupon> => {
  const normalized = normalizeCouponCode(code)
  const coupon = await findCouponByCode(normalized)

  if (!coupon) {
    throw AppError.badRequest(`El cupón "${normalized}" no existe`)
  }

  const issue = getCouponIssue(coupon, subtotal)

  if (issue) {
    throw AppError.badRequest(issue)
  }

  const discount = computeCouponDiscount(coupon, subtotal)

  return { coupon, discount, total: roundCurrency(subtotal - discount) }
}

// Reserva un uso del cupón de forma atómica: el filtro vuelve a chequear que
// esté activo, vigente y con usos disponibles en la misma operación que hace el
// $inc, así dos pedidos simultáneos no pueden superar maxUses.
// Devuelve false si ya no estaba disponible.
export const reserveCouponUse = async (couponId: Types.ObjectId | string): Promise<boolean> => {
  const now = new Date()

  const reserved = await Coupon.findOneAndUpdate(
    {
      _id: couponId,
      active: true,
      validFrom: { $lte: now },
      validTo: { $gte: now },
      // maxUses null (o inexistente) = sin tope
      $or: [{ maxUses: null }, { $expr: { $lt: ["$usedCount", "$maxUses"] } }]
    },
    { $inc: { usedCount: 1 } },
    { new: true }
  )
    .select("_id")
    .lean()

  return Boolean(reserved)
}

// Devuelve el uso reservado si el pedido no se pudo crear (rollback)
export const releaseCouponUse = async (couponId: Types.ObjectId | string): Promise<void> => {
  await Coupon.updateOne({ _id: couponId, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } })
}
