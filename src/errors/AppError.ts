// Error de aplicación con código HTTP. Cualquier throw de un AppError
// es capturado por errorMiddleware y devuelto con el mismo formato de siempre:
// { success: false, error: "mensaje" }
export default class AppError extends Error {
  readonly statusCode: number
  readonly details?: unknown

  constructor(statusCode: number, message: string, details?: unknown) {
    super(message)
    this.name = "AppError"
    this.statusCode = statusCode
    this.details = details
    Error.captureStackTrace(this, AppError)
  }

  static badRequest(message = "Solicitud inválida", details?: unknown) {
    return new AppError(400, message, details)
  }

  static unauthorized(message = "No autorizado") {
    return new AppError(401, message)
  }

  static forbidden(message = "No tenés permisos para realizar esta acción") {
    return new AppError(403, message)
  }

  static notFound(message = "Recurso no encontrado") {
    return new AppError(404, message)
  }

  static conflict(message = "El recurso ya existe", details?: unknown) {
    return new AppError(409, message, details)
  }

  static tooLarge(message = "El archivo es demasiado grande") {
    return new AppError(413, message)
  }

  static unavailable(message = "Servicio no disponible") {
    return new AppError(503, message)
  }
}
