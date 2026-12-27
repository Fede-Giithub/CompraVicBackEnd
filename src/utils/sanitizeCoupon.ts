import Icoupon, { CouponType } from "../interfaces/Icoupon"

export interface SanitizedCoupon {
  id: string
  code: string
  type: CouponType
  value: number
  minPurchase: number
  maxUses: number | null
  usedCount: number
  validFrom: Date
  validTo: Date
  active: boolean
  createdAt: Date | null
  updatedAt: Date | null
}

// Igual que con el usuario: se devuelve `id` (string) en lugar del _id de Mongo
export const sanitizeCoupon = (coupon: {
  _id: unknown
  code: string
  type: CouponType
  value: number
  minPurchase?: number | null
  maxUses?: number | null
  usedCount?: number | null
  validFrom: Date
  validTo: Date
  active?: boolean | null
  createdAt?: Date | null
  updatedAt?: Date | null
}): SanitizedCoupon => ({
  id: String(coupon._id),
  code: coupon.code,
  type: coupon.type,
  value: coupon.value,
  minPurchase: coupon.minPurchase ?? 0,
  // null = sin tope de usos
  maxUses: coupon.maxUses ?? null,
  usedCount: coupon.usedCount ?? 0,
  validFrom: coupon.validFrom,
  validTo: coupon.validTo,
  // Los cupones viejos sin el campo se consideran activos
  active: coupon.active !== false,
  createdAt: coupon.createdAt ?? null,
  updatedAt: coupon.updatedAt ?? null
})
