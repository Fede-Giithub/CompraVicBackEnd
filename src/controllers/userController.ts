import { NextFunction, Request, Response } from "express"
import bcrypt from "bcryptjs"
import jwt, { SignOptions } from "jsonwebtoken"
import env from "../config/env"
import AppError from "../errors/AppError"
import User from "../model/UserModel"
import { escapeRegex } from "../utils/escapeRegex"
import { sanitizeUser } from "../utils/sanitizeUser"
import { loginUserSchema, registerUserSchema } from "../validators/userValidator"

const BCRYPT_ROUNDS = 10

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
}

export default UserController
