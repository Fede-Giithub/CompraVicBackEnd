import { Types } from "mongoose"
import AppError from "../errors/AppError"

// Valida que un id de Mongo sea válido antes de usarlo en una query
export const assertValidObjectId = (id: string, message = "ID inválido"): void => {
  if (!Types.ObjectId.isValid(id)) {
    throw AppError.badRequest(message)
  }
}
