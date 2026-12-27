// Direcciones de envío del usuario logueado (Fase 3 / Etapa 3A)
//
// Se guardan como subdocumentos dentro de User (addresses): cada dirección
// tiene su propio _id, que es el addressId que usa el frontend para editarla
// o borrarla. Regla: si el usuario tiene direcciones, siempre hay exactamente
// una con isDefault: true (la que se propone al comprar).

import { NextFunction, Request, Response } from "express"
import { Types } from "mongoose"
import AppError from "../errors/AppError"
import IAddress from "../interfaces/Iaddress"
import User from "../model/UserModel"
import { assertValidObjectId } from "../utils/objectId"
import { sanitizeAddress } from "../utils/sanitizeUser"
import { addressSchema, updateAddressSchema } from "../validators/addressValidator"

// Tope de direcciones por usuario: evita que el array crezca sin límite
const MAX_ADDRESSES = 20

// Subdocumento tal como se guarda en Mongo (siempre con _id)
type StoredAddress = IAddress & { _id: Types.ObjectId }

const requireUserId = (req: Request): string => {
  const userId = req.user?.id

  if (!userId) {
    throw AppError.unauthorized("El token es requerido")
  }

  return userId
}

// Las direcciones se leen y se escriben completas: son pocas y así se mantiene
// la regla de "una sola predeterminada" sin operaciones atómicas complejas
const getAddresses = async (userId: string): Promise<StoredAddress[]> => {
  const user = await User.findById(userId).select("addresses").lean()

  if (!user) {
    throw AppError.unauthorized("La sesión ya no es válida")
  }

  return (user.addresses ?? []) as StoredAddress[]
}

const saveAddresses = async (userId: string, addresses: StoredAddress[]): Promise<void> => {
  await User.updateOne({ _id: userId }, { $set: { addresses } })
}

class addressController {
  // GET http://localhost:3000/users/me/addresses
  static getAddresses = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = requireUserId(req)
      const addresses = await getAddresses(userId)

      res.json({ success: true, data: addresses.map(sanitizeAddress) })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/users/me/addresses
  // body: { alias, street, number, apartment?, postalCode, city, province, isDefault? }
  static createAddress = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = requireUserId(req)
      const input = addressSchema.parse(req.body ?? {})

      const addresses = await getAddresses(userId)

      if (addresses.length >= MAX_ADDRESSES) {
        throw AppError.badRequest(`No podés guardar más de ${MAX_ADDRESSES} direcciones`)
      }

      // La primera dirección queda como predeterminada aunque no lo pidan
      const isDefault = input.isDefault === true || addresses.length === 0

      if (isDefault) {
        addresses.forEach((address) => {
          address.isDefault = false
        })
      }

      addresses.push({
        _id: new Types.ObjectId(),
        alias: input.alias,
        street: input.street,
        number: input.number,
        apartment: input.apartment ?? "",
        postalCode: input.postalCode,
        city: input.city,
        province: input.province,
        isDefault
      })

      await saveAddresses(userId, addresses)

      res.status(201).json({
        success: true,
        message: "Dirección creada correctamente",
        data: addresses.map(sanitizeAddress)
      })
    } catch (error) {
      next(error)
    }
  }

  // PATCH http://localhost:3000/users/me/addresses/:addressId
  // body: cualquiera de los campos de la dirección -> solo se pisan los enviados
  static updateAddress = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = requireUserId(req)
      const addressId = req.params.addressId as string

      assertValidObjectId(addressId, "ID de dirección inválido")

      const input = updateAddressSchema.parse(req.body ?? {})

      const addresses = await getAddresses(userId)
      const address = addresses.find((item) => String(item._id) === addressId)

      if (!address) {
        throw AppError.notFound("Dirección no encontrada")
      }

      // Solo se pisan los campos enviados
      Object.assign(address, input)

      if (input.isDefault === true) {
        // La nueva predeterminada le quita el flag a las demás
        addresses.forEach((item) => {
          if (String(item._id) !== addressId) {
            item.isDefault = false
          }
        })
      }

      // Siempre que haya direcciones tiene que quedar una predeterminada: si se
      // desmarcó la que había, se promueve otra (y si es la única, queda igual)
      if (!addresses.some((item) => item.isDefault)) {
        const fallback = addresses.find((item) => String(item._id) !== addressId) ?? address

        fallback.isDefault = true
      }

      await saveAddresses(userId, addresses)

      res.json({
        success: true,
        message: "Dirección actualizada correctamente",
        data: addresses.map(sanitizeAddress)
      })
    } catch (error) {
      next(error)
    }
  }

  // DELETE http://localhost:3000/users/me/addresses/:addressId
  static deleteAddress = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = requireUserId(req)
      const addressId = req.params.addressId as string

      assertValidObjectId(addressId, "ID de dirección inválido")

      const addresses = await getAddresses(userId)
      const index = addresses.findIndex((item) => String(item._id) === addressId)

      if (index === -1) {
        throw AppError.notFound("Dirección no encontrada")
      }

      addresses.splice(index, 1)

      // Si se borró la predeterminada, la primera que queda pasa a serlo
      if (addresses.length > 0 && !addresses.some((item) => item.isDefault)) {
        addresses[0].isDefault = true
      }

      await saveAddresses(userId, addresses)

      res.json({
        success: true,
        message: "Dirección eliminada correctamente",
        data: addresses.map(sanitizeAddress)
      })
    } catch (error) {
      next(error)
    }
  }
}

export default addressController
