import { NextFunction, Request, Response } from "express"
import bcrypt from "bcryptjs"
import { createHash, randomBytes } from "node:crypto"
import jwt, { SignOptions } from "jsonwebtoken"
import env from "../config/env"
import AppError from "../errors/AppError"
import User from "../model/UserModel"
import { sendPasswordResetEmail } from "../services/emailService"
import { escapeRegex } from "../utils/escapeRegex"
import { sanitizeUser } from "../utils/sanitizeUser"
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginUserSchema,
  registerUserSchema,
  resetPasswordSchema,
  updateProfileSchema
} from "../validators/userValidator"

const BCRYPT_ROUNDS = 10

// Recuperación de contraseña (Fase 3 / Etapa 3A): token aleatorio de 32 bytes
// (64 caracteres hex) que vence a la hora y se puede usar una sola vez
const RESET_TOKEN_BYTES = 32
const RESET_TOKEN_TTL_MINUTES = 60
const RESET_TOKEN_TTL_MS = RESET_TOKEN_TTL_MINUTES * 60 * 1000

// En la base se guarda el hash SHA-256 del token, nunca el token que viaja en
// el mail: así una lectura de la DB no alcanza para resetear una cuenta
const hashResetToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex")

// Mensaje único de forgot-password: no revela si el email existe o no
const FORGOT_PASSWORD_MESSAGE =
  "Si el email está registrado, vas a recibir un correo con instrucciones para restablecer tu contraseña."

// Busca el usuario por email sin distinguir mayúsculas/minúsculas: así siguen
// funcionando los usuarios viejos registrados con mayúsculas y no se crean duplicados
const findUserByEmail = (email: string) => {
  return User.findOne({ email: { $regex: new RegExp(`^${escapeRegex(email)}$`, "i") } })
}

class UserController {
  // POST http://localhost:3000/auth/register
  static register = async (req: Request, res: Response, next: NextFunction): Promise<void | Response> => {
    try {
      const { email, password } = registerUserSchema.parse(req.body ?? {})

      const existingUser = await findUserByEmail(email).lean()

      if (existingUser) {
        throw AppError.conflict("El usuario ya existe en la base de datos.")
      }

      // hash de la contraseña
      const hash = await bcrypt.hash(password, BCRYPT_ROUNDS)

      // por defecto el rol es "user"
      const newUser = await User.create({ email, password: hash, role: "user" })

      // sanitizeUser evita devolver el hash de la contraseña en la respuesta
      res.status(201).json({ success: true, data: sanitizeUser(newUser) })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/auth/login
  // body: { "email": "gabi@gmail.com", "password": "pepe1234" }
  static login = async (req: Request, res: Response, next: NextFunction): Promise<void | Response> => {
    try {
      const { email, password } = loginUserSchema.parse(req.body ?? {})

      const user = await findUserByEmail(email).lean()

      if (!user) {
        throw AppError.unauthorized("Email o contraseña incorrectos")
      }

      // validar la contraseña
      const isValid = await bcrypt.compare(password, user.password)

      if (!isValid) {
        throw AppError.unauthorized("Email o contraseña incorrectos")
      }

      // Cuenta suspendida (Fase 3 / Etapa 3A): no puede iniciar sesión.
      // Se valida después de la contraseña para no revelar el estado de la cuenta
      if (user.active === false) {
        throw AppError.forbidden("Tu cuenta está suspendida. Contactá al administrador.")
      }

      const token = jwt.sign(
        { id: String(user._id), email: user.email, role: user.role },
        env.JWT_SECRET,
        { expiresIn: env.JWT_EXPIRES_IN as SignOptions["expiresIn"] }
      )

      res.json({ success: true, token, role: user.role })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/auth/create-admin (solo admin: lo valida requireRole en la ruta)
  static createAdmin = async (req: Request, res: Response, next: NextFunction): Promise<void | Response> => {
    try {
      const { email, password } = registerUserSchema.parse(req.body ?? {})

      const existingUser = await findUserByEmail(email).lean()

      if (existingUser) {
        throw AppError.conflict("El usuario ya existe")
      }

      const hash = await bcrypt.hash(password, BCRYPT_ROUNDS)

      await User.create({ email, password: hash, role: "admin" })

      res.status(201).json({
        success: true,
        message: "Administrador creado exitosamente",
        data: { email, role: "admin" }
      })
    } catch (error) {
      next(error)
    }
  }

  // ---- Perfil, sesión y contraseña (Fase 3 / Etapa 3A) ----

  // GET http://localhost:3000/auth/me (usuario logueado)
  // Datos sanitizados + direcciones: el frontend lo llama al recargar para
  // restaurar la sesión (el token vive en memoria/cookie, no los datos)
  static me = async (req: Request, res: Response, next: NextFunction): Promise<void | Response> => {
    try {
      const userId = req.user?.id

      if (!userId) {
        throw AppError.unauthorized("El token es requerido")
      }

      // El hash de la contraseña nunca sale; los campos de reset ya tienen
      // select: false en el modelo
      const user = await User.findById(userId).select("-password").lean()

      if (!user) {
        throw AppError.unauthorized("La sesión ya no es válida")
      }

      res.json({ success: true, data: sanitizeUser(user) })
    } catch (error) {
      next(error)
    }
  }

  // PATCH http://localhost:3000/auth/me
  // body: { "name"?: "...", "phone"?: "..." } -> solo se tocan los campos enviados
  static updateMe = async (req: Request, res: Response, next: NextFunction): Promise<void | Response> => {
    try {
      const userId = req.user?.id

      if (!userId) {
        throw AppError.unauthorized("El token es requerido")
      }

      const { name, phone } = updateProfileSchema.parse(req.body ?? {})

      const update: Record<string, string> = {}

      if (name !== undefined) update.name = name
      if (phone !== undefined) update.phone = phone

      const user = await User.findByIdAndUpdate(userId, { $set: update }, { new: true })
        .select("-password")
        .lean()

      if (!user) {
        throw AppError.unauthorized("La sesión ya no es válida")
      }

      res.json({ success: true, data: sanitizeUser(user) })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/auth/change-password (usuario logueado)
  // body: { "currentPassword": "...", "newPassword": "..." }
  static changePassword = async (req: Request, res: Response, next: NextFunction): Promise<void | Response> => {
    try {
      const userId = req.user?.id

      if (!userId) {
        throw AppError.unauthorized("El token es requerido")
      }

      const { currentPassword, newPassword } = changePasswordSchema.parse(req.body ?? {})

      const user = await User.findById(userId).select("password").lean()

      if (!user) {
        throw AppError.unauthorized("La sesión ya no es válida")
      }

      const isValid = await bcrypt.compare(currentPassword, user.password)

      if (!isValid) {
        throw AppError.badRequest("La contraseña actual es incorrecta")
      }

      const hash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS)

      // Si había un reset pendiente se invalida: la contraseña ya cambió
      await User.updateOne(
        { _id: userId },
        {
          $set: {
            password: hash,
            resetPasswordToken: null,
            resetPasswordExpires: null
          }
        }
      )

      res.json({ success: true, message: "Contraseña actualizada correctamente" })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/auth/forgot-password
  // body: { "email": "usuario@mail.com" }
  // Responde SIEMPRE 200 con el mismo mensaje: no se filtra si el email existe
  static forgotPassword = async (req: Request, res: Response, next: NextFunction): Promise<void | Response> => {
    try {
      const { email } = forgotPasswordSchema.parse(req.body ?? {})

      const user = await findUserByEmail(email).lean()

      if (!user || user.active === false) {
        return res.json({ success: true, message: FORGOT_PASSWORD_MESSAGE })
      }

      const token = randomBytes(RESET_TOKEN_BYTES).toString("hex")

      // Se guarda el hash del token y su vencimiento (1 hora); si se pide un
      // token nuevo, el anterior deja de servir automáticamente
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            resetPasswordToken: hashResetToken(token),
            resetPasswordExpires: new Date(Date.now() + RESET_TOKEN_TTL_MS)
          }
        }
      )

      const resetUrl = `${env.FRONTEND_URL.replace(/\/+$/, "")}/reset-password?token=${token}`

      if (!env.emailConfigured) {
        // Sin casilla configurada no hay forma de mandar el mail. En desarrollo
        // se loguea el link para poder probar a mano; en producción no se loguea
        console.error("✉️  No se envió el mail de recuperación: falta configurar EMAIL_USER / EMAIL_PASS")

        if (!env.isProd) {
          console.log(`🔑 Link de recuperación (solo dev): ${resetUrl}`)
        }

        return res.json({ success: true, message: FORGOT_PASSWORD_MESSAGE })
      }

      try {
        await sendPasswordResetEmail(user.email, resetUrl, RESET_TOKEN_TTL_MINUTES)
      } catch (mailError) {
        // Si el servicio de correo falla, se loguea pero se responde igual 200:
        // no se filtra si el email existe ni el estado del servidor de mail
        console.error("❌ Error al enviar el mail de recuperación:", mailError)
      }

      res.json({ success: true, message: FORGOT_PASSWORD_MESSAGE })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/auth/reset-password
  // body: { "token": "<el del mail>", "newPassword": "..." }
  static resetPassword = async (req: Request, res: Response, next: NextFunction): Promise<void | Response> => {
    try {
      const { token, newPassword } = resetPasswordSchema.parse(req.body ?? {})

      // Se busca por el hash del token y que no haya vencido
      const user = await User.findOne({
        resetPasswordToken: hashResetToken(token),
        resetPasswordExpires: { $gt: new Date() }
      }).lean()

      if (!user) {
        throw AppError.badRequest("El enlace es inválido o expiró. Pedí uno nuevo.")
      }

      const hash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS)

      // Token de un solo uso: se limpia al cambiar la contraseña
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            password: hash,
            resetPasswordToken: null,
            resetPasswordExpires: null
          }
        }
      )

      res.json({ success: true, message: "Contraseña actualizada. Ya podés iniciar sesión." })
    } catch (error) {
      next(error)
    }
  }
}

export default UserController
