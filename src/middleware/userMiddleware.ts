import { NextFunction, Request, Response } from "express"
import { verify } from "jsonwebtoken"
import env from "../config/env"
import AppError from "../errors/AppError"
import IUserTokenPayload from "../interfaces/IUserTokenPayload"
import User from "../model/UserModel"
import { assertValidObjectId } from "../utils/objectId"

declare global {
  namespace Express {
    interface Request {
      user?: IUserTokenPayload
    }
  }
}

// Valida el token JWT enviado en el header "Authorization: Bearer <token>"
// y revalida el usuario contra la base: si el usuario fue eliminado o cambió
// de rol, el token viejo deja de servir.
const getUserFromToken = async (req: Request): Promise<IUserTokenPayload> => {
  const header = req.headers.authorization

  if (!header) {
    throw AppError.unauthorized("El token es requerido")
  }

  const [scheme, token] = header.split(" ")

  if (!/^Bearer$/i.test(scheme ?? "") || !token) {
    throw AppError.unauthorized("El token es requerido (formato esperado: Bearer <token>)")
  }

  const payload = verify(token, env.JWT_SECRET) as IUserTokenPayload

  if (!payload?.id) {
    throw AppError.unauthorized("Token inválido")
  }

  assertValidObjectId(payload.id, "Token inválido")

  const user = await User.findById(payload.id).select("email role active").lean()

  if (!user) {
    throw AppError.unauthorized("La sesión ya no es válida")
  }

  // Cuenta suspendida (Fase 3 / Etapa 3A): el token deja de servir al instante.
  // Los usuarios viejos no tienen el campo guardado: solo se bloquea con false.
  if (user.active === false) {
    throw AppError.forbidden("Tu cuenta está suspendida. Contactá al administrador.")
  }

  return { id: String(user._id), email: user.email, role: user.role }
}

const userMiddleware = async (req: Request, _res: Response, next: NextFunction) => {
  try {
    req.user = await getUserFromToken(req)

    next()
  } catch (error) {
    next(error)
  }
}

// Igual que userMiddleware, pero el token es opcional: si no viene el header la
// request sigue sin usuario (carrito de invitados, que se identifica con el
// header x-session-id). Si el header viene, se valida igual que siempre.
export const optionalUserMiddleware = async (req: Request, _res: Response, next: NextFunction) => {
  if (req.user || !req.headers.authorization) {
    return next()
  }

  try {
    req.user = await getUserFromToken(req)

    next()
  } catch (error) {
    next(error)
  }
}

// Uso en las rutas: router.post("/", userMiddleware, requireRole("admin"), controller)
export const requireRole = (...roles: Array<IUserTokenPayload["role"]>) => {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(AppError.unauthorized("El token es requerido"))
    }

    if (!roles.includes(req.user.role)) {
      return next(AppError.forbidden())
    }

    next()
  }
}

export default userMiddleware
