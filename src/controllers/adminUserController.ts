import { NextFunction, Request, Response } from "express"
import { FilterQuery } from "mongoose"
import AppError from "../errors/AppError"
import IUser from "../interfaces/Iuser"
import User from "../model/UserModel"
import { cleanQuery } from "../utils/cleanQuery"
import { escapeRegex } from "../utils/escapeRegex"
import { assertValidObjectId } from "../utils/objectId"
import { sanitizeAdminUser } from "../utils/sanitizeUser"
import {
  adminUsersQuerySchema,
  updateUserRoleSchema,
  updateUserStatusSchema
} from "../validators/adminUserValidator"

// Gestión de usuarios del panel de administración (Fase 3 / Etapa 3B).
// El middleware vuelve a leer el usuario en cada request, así que un bloqueo o
// un cambio de rol se aplica al instante sobre los tokens ya emitidos.
class AdminUserController {
  // GET http://localhost:3000/admin/users?q=&role=&active=&page=&limit= (solo admin)
  // Listado paginado con búsqueda por email/nombre y filtros por rol y estado
  static getUsers = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const query = adminUsersQuerySchema.parse(cleanQuery(req.query))
      const filter: FilterQuery<IUser> = {}

      if (query.q) {
        // escapeRegex evita inyección de regex y ReDoS con lo que escribe el admin
        const contains = new RegExp(escapeRegex(query.q), "i")

        filter.$or = [{ email: contains }, { name: contains }]
      }

      if (query.role) {
        filter.role = query.role
      }

      if (query.active !== undefined) {
        // Los usuarios viejos no tienen el campo `active` guardado: se asumen activos
        filter.active = query.active ? { $ne: false } : false
      }

      const skip = (query.page - 1) * query.limit

      const [users, total] = await Promise.all([
        User.find(filter)
          // Sin el hash de la contraseña; el resto lo limpia sanitizeAdminUser
          .select("-password")
          // No hay campo createdAt: el _id desempata por fecha de alta
          .sort({ _id: -1 })
          .skip(skip)
          .limit(query.limit)
          .lean(),
        User.countDocuments(filter)
      ])

      res.json({
        success: true,
        data: users.map(sanitizeAdminUser),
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

  // PATCH http://localhost:3000/admin/users/:id/status (solo admin)
  // body: { active: boolean } -> activar / bloquear una cuenta
  static updateStatus = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = req.params.id as string

      assertValidObjectId(userId, "ID de usuario inválido")

      const { active } = updateUserStatusSchema.parse(req.body ?? {})

      // Un admin no puede bloquearse a sí mismo: se quedaría fuera del panel
      if (!active && userId === req.user?.id) {
        throw AppError.badRequest("No podés bloquear tu propia cuenta")
      }

      const user = await User.findByIdAndUpdate(userId, { $set: { active } }, { new: true })
        .select("-password")
        .lean()

      if (!user) {
        throw AppError.notFound("Usuario no encontrado")
      }

      res.json({
        success: true,
        message: active ? "Usuario activado correctamente" : "Usuario bloqueado correctamente",
        data: sanitizeAdminUser(user)
      })
    } catch (error) {
      next(error)
    }
  }

  // PATCH http://localhost:3000/admin/users/:id/role (solo admin)
  // body: { role: "user" | "admin" }
  static updateRole = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const userId = req.params.id as string

      assertValidObjectId(userId, "ID de usuario inválido")

      const { role } = updateUserRoleSchema.parse(req.body ?? {})

      // El último admin activo no puede quitarse su propio rol: el panel quedaría sin acceso
      if (role === "user" && userId === req.user?.id) {
        const otherAdmins = await User.countDocuments({
          _id: { $ne: userId },
          role: "admin",
          active: { $ne: false }
        })

        if (otherAdmins === 0) {
          throw AppError.badRequest(
            "No podés quitarte el rol de administrador: sos el último admin activo"
          )
        }
      }

      const user = await User.findByIdAndUpdate(userId, { $set: { role } }, { new: true })
        .select("-password")
        .lean()

      if (!user) {
        throw AppError.notFound("Usuario no encontrado")
      }

      res.json({
        success: true,
        message: role === "admin" ? "Usuario promovido a administrador" : "Rol de administrador quitado",
        data: sanitizeAdminUser(user)
      })
    } catch (error) {
      next(error)
    }
  }
}

export default AdminUserController
