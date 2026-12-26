import { NextFunction, Request, Response } from "express"
import multer from "multer"
import { ZodError } from "zod"
import { JsonWebTokenError, TokenExpiredError } from "jsonwebtoken"
import AppError from "../errors/AppError"
import env from "../config/env"

const send = (res: Response, status: number, error: unknown) =>
  res.status(status).json({ success: false, error })

// Se registra después de todas las rutas: cualquier request que no matchee cae acá
export const notFoundHandler = (__: Request, res: Response) => {
  return send(res, 404, "El recurso no se encuentra")
}

// Traduce cualquier error (AppError, Zod, Multer, Mongoose, JWT, inesperado)
// a una respuesta JSON con el mismo contrato de siempre: { success: false, error }
export const errorHandler = (
  error: unknown,
  __: Request,
  res: Response,
  next: NextFunction
) => {
  if (res.headersSent) return next(error)

  // Validación de datos (Zod): se devuelve el detalle por campo, igual que antes
  if (error instanceof ZodError) {
    return send(res, 400, error.flatten().fieldErrors)
  }

  if (error instanceof AppError) {
    return send(res, error.statusCode, error.message)
  }

  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      return send(res, 413, `La imagen no puede superar los ${env.MAX_UPLOAD_MB}MB`)
    }
    return send(res, 400, `Error al subir el archivo: ${error.message}`)
  }

  if (error instanceof TokenExpiredError) {
    return send(res, 401, "El token expiró, iniciá sesión nuevamente")
  }

  if (error instanceof JsonWebTokenError) {
    return send(res, 401, "Token inválido")
  }

  const err = error as {
    name?: string
    message?: string
    code?: number
    keyValue?: Record<string, unknown>
    status?: number
    statusCode?: number
  }

  // Errores de body-parser (JSON mal formado, body más grande que el límite)
  const httpStatus = err?.status ?? err?.statusCode

  if (typeof httpStatus === "number" && httpStatus >= 400 && httpStatus < 500) {
    return send(
      res,
      httpStatus,
      httpStatus === 413
        ? `El cuerpo de la petición supera el límite permitido (${env.JSON_BODY_LIMIT})`
        : "El cuerpo de la petición no es un JSON válido"
    )
  }

  // Errores propios de Mongoose
  if (err?.name === "ValidationError") {
    return send(res, 400, err.message ?? "Datos inválidos")
  }

  if (err?.name === "CastError") {
    return send(res, 400, "ID inválido")
  }

  // Índice único duplicado (ej: email repetido)
  if (err?.code === 11000) {
    const field = Object.keys(err.keyValue ?? {})[0]
    return send(res, 409, field ? `El valor de "${field}" ya está en uso` : "El registro ya existe")
  }

  // Cualquier error no controlado: se loguea y no se filtra el detalle en producción
  console.error("❌ Error no controlado:", error)

  return send(res, 500, env.isProd ? "Error interno del servidor" : err?.message ?? "Error interno del servidor")
}
