// Direcciones de envío del usuario logueado (Fase 3 / Etapa 3A)
// Se monta en /users/me/addresses

// GET    http://localhost:3000/users/me/addresses
// POST   http://localhost:3000/users/me/addresses
// PATCH  http://localhost:3000/users/me/addresses/:addressId
// DELETE http://localhost:3000/users/me/addresses/:addressId

import { Router } from "express"
import addressController from "../controllers/addressController"
import userMiddleware from "../middleware/userMiddleware"

const addressRouter = Router()

// userMiddleware valida el token, que el usuario exista y que la cuenta siga activa
addressRouter.get("/", userMiddleware, addressController.getAddresses)
addressRouter.post("/", userMiddleware, addressController.createAddress)
addressRouter.patch("/:addressId", userMiddleware, addressController.updateAddress)
addressRouter.delete("/:addressId", userMiddleware, addressController.deleteAddress)

export default addressRouter
