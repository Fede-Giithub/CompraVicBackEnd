// Favoritos del usuario logueado (Fase 1 / Etapa 1C)
// Se monta en /users

// GET  http://localhost:3000/users/me/favorites
// POST http://localhost:3000/users/me/favorites/:productId

import { Router } from "express"
import favoriteController from "../controllers/favoriteController"
import userMiddleware from "../middleware/userMiddleware"

const favoriteRouter = Router()

// Cualquier usuario logueado puede ver y tocar sus propios favoritos
favoriteRouter.get("/me/favorites", userMiddleware, favoriteController.getFavorites)
favoriteRouter.post("/me/favorites/:productId", userMiddleware, favoriteController.toggleFavorite)

export default favoriteRouter
