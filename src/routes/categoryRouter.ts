// EL ROUTER VALIDA METODOS Y RUTAS PROPIAS DE LA ENTIDAD
// http://localhost:3000/categories

import { Router } from "express"
import categoryController from "../controllers/categoryController"
import upload from "../middleware/uploadMiddleware"
import userMiddleware, { requireRole } from "../middleware/userMiddleware"

const categoryRouter = Router()

// Público: categorías activas con la cantidad de productos activos
categoryRouter.get("/", categoryController.getCategories)
// Solo admin: todas las categorías (incluye inactivas), debe ir antes de /:id
categoryRouter.get(
  "/admin/all",
  userMiddleware,
  requireRole("admin"),
  categoryController.getAllCategoriesAdmin
)
// Público: una categoría por ObjectId o slug
categoryRouter.get("/:id", categoryController.getCategory)

// Rutas solo para admin: crear, modificar y eliminar categorías
categoryRouter.post(
  "/",
  userMiddleware,
  requireRole("admin"),
  upload.single("img"),
  categoryController.addCategory
)
categoryRouter.patch(
  "/:id",
  userMiddleware,
  requireRole("admin"),
  upload.single("img"),
  categoryController.updateCategory
)
categoryRouter.delete("/:id", userMiddleware, requireRole("admin"), categoryController.deleteCategory)

export default categoryRouter
