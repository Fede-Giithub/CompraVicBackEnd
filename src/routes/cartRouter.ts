// Carrito de compras persistente (Fase 2 / Paso 2A)
// Se monta en /cart
//
// GET    http://localhost:3000/cart
// POST   http://localhost:3000/cart/items
// PATCH  http://localhost:3000/cart/items/:productId
// DELETE http://localhost:3000/cart/items/:productId
// DELETE http://localhost:3000/cart
// POST   http://localhost:3000/cart/merge
//
// El carrito se identifica por el token (Authorization: Bearer) o, si es un
// invitado, por el header x-session-id. Por eso estas rutas usan
// optionalUserMiddleware: el token no es obligatorio, pero si viene se valida.

import { Router } from "express"
import cartController from "../controllers/cartController"
import userMiddleware, { optionalUserMiddleware } from "../middleware/userMiddleware"

const cartRouter = Router()

// Fusionar el carrito de invitado con el del usuario: acá el token es obligatorio
cartRouter.post("/merge", userMiddleware, cartController.mergeCart)

cartRouter.get("/", optionalUserMiddleware, cartController.getCart)
cartRouter.post("/items", optionalUserMiddleware, cartController.addItem)
cartRouter.patch("/items/:productId", optionalUserMiddleware, cartController.updateItemQuantity)
cartRouter.delete("/items/:productId", optionalUserMiddleware, cartController.removeItem)
cartRouter.delete("/", optionalUserMiddleware, cartController.clearCart)

export default cartRouter
