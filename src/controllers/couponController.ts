import { NextFunction, Request, Response } from "express"
import { FilterQuery } from "mongoose"
import AppError from "../errors/AppError"
import Icoupon from "../interfaces/Icoupon"
import Coupon from "../model/CouponModel"
import {
  computeCouponDiscount,
  findCouponByCode,
  getCouponIssue,
  normalizeCouponCode
} from "../services/couponService"
import { cleanQuery } from "../utils/cleanQuery"
import { escapeRegex } from "../utils/escapeRegex"
import { assertValidObjectId } from "../utils/objectId"
import { roundCurrency } from "../utils/pricing"
import { sanitizeCoupon } from "../utils/sanitizeCoupon"
import {
  adminCouponsQuerySchema,
  createCouponSchema,
  updateCouponSchema,
  validateCouponSchema
} from "../validators/couponValidator"

// El código es único (el índice de Mongo también lo garantiza: 11000 -> 409)
const couponCodeIsTaken = async (code: string, excludeId?: string): Promise<boolean> => {
  const filter: FilterQuery<Icoupon> = { code }

  if (excludeId) filter._id = { $ne: excludeId }

  return Boolean(await Coupon.exists(filter))
}

class CouponController {
  // GET http://localhost:3000/admin/coupons?q=&active=&page=&limit= (solo admin)
  // Listado paginado para el panel; q busca por código sin distinguir mayúsculas
  static getCoupons = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const query = adminCouponsQuerySchema.parse(cleanQuery(req.query))
      const filter: FilterQuery<Icoupon> = {}

      if (query.q) {
        // escapeRegex evita inyección de regex y ReDoS con lo que escribe el admin
        filter.code = new RegExp(escapeRegex(query.q), "i")
      }

      if (query.active !== undefined) {
        // Los cupones viejos sin el campo se consideran activos
        filter.active = query.active ? { $ne: false } : false
      }

      const skip = (query.page - 1) * query.limit

      const [coupons, total] = await Promise.all([
        Coupon.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip(skip)
          .limit(query.limit)
          .lean(),
        Coupon.countDocuments(filter)
      ])

      res.json({
        success: true,
        data: coupons.map(sanitizeCoupon),
        meta: {
          page: query.page,
          limit: query.limit,
          total,
          pages: Math.ceil(total / query.limit)
        }
      })
    } catch (error) {
      next(error)
    }
  }

  // GET http://localhost:3000/admin/coupons/:id (solo admin)
  static getCoupon = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const couponId = req.params.id as string

      assertValidObjectId(couponId, "ID de cupón inválido")

      const coupon = await Coupon.findById(couponId).lean()

      if (!coupon) {
        throw AppError.notFound("Cupón no encontrado")
      }

      res.json({
        success: true,
        data: sanitizeCoupon(coupon)
      })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/admin/coupons (solo admin)
  // body: { code, type: "percent"|"fixed", value, minPurchase?, maxUses?, validFrom?, validTo, active? }
  static createCoupon = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const data = createCouponSchema.parse(req.body ?? {})

      if (await couponCodeIsTaken(data.code)) {
        throw AppError.conflict(`Ya existe un cupón con el código "${data.code}"`)
      }

      const coupon = await Coupon.create({
        code: data.code,
        type: data.type,
        value: data.value,
        minPurchase: data.minPurchase ?? 0,
        maxUses: data.maxUses ?? null,
        validFrom: data.validFrom ?? new Date(),
        validTo: data.validTo,
        active: data.active ?? true
      })

      res.status(201).json({
        success: true,
        message: "Cupón creado correctamente",
        data: sanitizeCoupon(coupon)
      })
    } catch (error) {
      next(error)
    }
  }

  // PATCH http://localhost:3000/admin/coupons/:id (solo admin)
  // Se puede editar cualquier campo salvo usedCount (lo maneja el checkout)
  static updateCoupon = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const couponId = req.params.id as string

      assertValidObjectId(couponId, "ID de cupón inválido")

      const existing = await Coupon.findById(couponId).lean()

      if (!existing) {
        throw AppError.notFound("Cupón no encontrado")
      }

      const input = updateCouponSchema.parse(req.body ?? {})

      if (Object.keys(input).length === 0) {
        throw AppError.badRequest("No se enviaron campos para actualizar")
      }

      if (input.code && (await couponCodeIsTaken(input.code, couponId))) {
        throw AppError.conflict(`Ya existe un cupón con el código "${input.code}"`)
      }

      // Las reglas que cruzan campos se validan contra el cupón guardado (merge parcial)
      const type = input.type ?? existing.type
      const value = input.value ?? existing.value
      const validFrom = input.validFrom ?? existing.validFrom
      const validTo = input.validTo ?? existing.validTo
      const maxUses = input.maxUses !== undefined ? input.maxUses : (existing.maxUses ?? null)
      const usedCount = existing.usedCount ?? 0

      if (validTo <= validFrom) {
        throw AppError.badRequest("La fecha de fin debe ser posterior a la de inicio")
      }

      if (type === "percent" && value > 100) {
        throw AppError.badRequest("Un cupón porcentual no puede superar el 100%")
      }

      // Bajar el tope por debajo de los usos ya registrados dejaría el cupón agotado
      if (maxUses !== null && maxUses < usedCount) {
        throw AppError.badRequest(
          `El máximo de usos no puede ser menor que las veces que ya se usó el cupón (${usedCount})`
        )
      }

      const coupon = await Coupon.findByIdAndUpdate(
        couponId,
        { $set: input },
        { new: true, runValidators: true }
      ).lean()

      if (!coupon) {
        throw AppError.notFound("Cupón no encontrado")
      }

      res.json({
        success: true,
        message: "Cupón actualizado correctamente",
        data: sanitizeCoupon(coupon)
      })
    } catch (error) {
      next(error)
    }
  }

  // DELETE http://localhost:3000/admin/coupons/:id (solo admin)
  // Borrado físico: los pedidos guardan el código del cupón como texto, así que
  // el historial de compras no se rompe
  static deleteCoupon = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const couponId = req.params.id as string

      assertValidObjectId(couponId, "ID de cupón inválido")

      const coupon = await Coupon.findByIdAndDelete(couponId).lean()

      if (!coupon) {
        throw AppError.notFound("Cupón no encontrado")
      }

      res.json({
        success: true,
        message: "Cupón eliminado correctamente",
        data: sanitizeCoupon(coupon)
      })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/coupons/validate (público)
  // body: { code, subtotal }
  // Siempre responde 200 (salvo datos mal formados): la vigencia se informa con
  // valid true/false, que es lo que el carrito necesita para mostrar el mensaje y
  // recalcular el total. No reserva uso: eso pasa recién al crear el pedido.
  static validateCoupon = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const { code, subtotal } = validateCouponSchema.parse(req.body ?? {})
      const normalized = normalizeCouponCode(code)
      const base = { code: normalized, subtotal, discount: 0, total: roundCurrency(subtotal) }
      const coupon = await findCouponByCode(normalized)

      if (!coupon) {
        return res.json({
          success: true,
          data: { ...base, valid: false, message: "El cupón no existe" }
        })
      }

      const issue = getCouponIssue(coupon, subtotal)

      if (issue) {
        return res.json({
          success: true,
          data: { ...base, valid: false, message: issue }
        })
      }

      const discount = computeCouponDiscount(coupon, subtotal)

      res.json({
        success: true,
        data: {
          code: normalized,
          subtotal,
          valid: true,
          discount,
          total: roundCurrency(subtotal - discount),
          message: "Cupón válido",
          coupon: sanitizeCoupon(coupon)
        }
      })
    } catch (error) {
      next(error)
    }
  }
}

export default CouponController
