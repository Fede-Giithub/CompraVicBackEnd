// EL ROUTER VALIDA METODOS Y RUTAS PROPIAS DE LA ENTIDAD

// GET http://localhost:3000/products

import { Router } from "express"
import { MAX_PRODUCT_IMAGES } from "../constants"
import productController from "../controllers/productController"
import reviewController from "../controllers/reviewController"
import upload from "../middleware/uploadMiddleware"
import userMiddleware, { requireRole } from "../middleware/userMiddleware"

const productRouter = Router()

// TODAS LAS PETICIONES QUE LLEGAN AL PRODUCTROUTER EMPIEZAN CON
// http://localhost:3000/products/

// Hasta MAX_PRODUCT_IMAGES archivos por pedido, en el campo "img" (compatibilidad)
// o en "images" (nuevo, multi-imagen)
const uploadProductImages = upload.fields([
  { name: "img", maxCount: MAX_PRODUCT_IMAGES },
  { name: "images", maxCount: MAX_PRODUCT_IMAGES }
])

productRouter.get("/", productController.getAllProducts)
// Autocomplete del front (mínimo 2 caracteres). Va antes de /:id para que
// "suggestions" no se interprete como un id de producto
productRouter.get("/suggestions", productController.getSuggestions)
// Solo admin: incluye inactivos y, con ?includeDeleted=true, los eliminados
productRouter.get("/admin/all", userMiddleware, requireRole("admin"), productController.getAllProductsAdmin)
productRouter.get("/:id", productController.getProduct)
// Productos relacionados (Fase 4 / Etapa 4C): misma categoría y/o tags en común.
// Ruta pública, hasta 4 productos, sin el producto consultado
productRouter.get("/:id/related", productController.getRelated)

// Reseñas del producto (Etapa 1C): listado público paginado y alta para
// cualquier usuario logueado. La edición y la baja viven en /reviews/:id
productRouter.get("/:id/reviews", reviewController.getProductReviews)
productRouter.post("/:id/reviews", userMiddleware, reviewController.addReview)

// Rutas solo para admin: crear, modificar, restaurar y eliminar productos
productRouter.post(
  "/",
  userMiddleware,
  requireRole("admin"),
  uploadProductImages,
  productController.addProduct
)
productRouter.patch(
  "/:id",
  userMiddleware,
  requireRole("admin"),
  uploadProductImages,
  productController.updateProduct
)
// Deshace el soft delete
productRouter.patch("/:id/restore", userMiddleware, requireRole("admin"), productController.restoreProduct)
productRouter.delete("/:id", userMiddleware, requireRole("admin"), productController.deleteProduct)

export default productRouter
