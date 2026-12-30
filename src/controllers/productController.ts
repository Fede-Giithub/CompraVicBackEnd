import { NextFunction, Request, Response } from "express"
import { FilterQuery, Types } from "mongoose"
import { MAX_PRODUCT_IMAGES } from "../constants"
import AppError from "../errors/AppError"
import Iproduct, { IProductImage } from "../interfaces/Iproduct"
import Cart from "../model/CartModel"
import Product from "../model/ProductModel"
import Review from "../model/ReviewModel"
import User from "../model/UserModel"
import { findCategoryByRef } from "./categoryController"
import { getRelatedProducts } from "../services/recommendationService"
import { cleanQuery } from "../utils/cleanQuery"
import { escapeRegex } from "../utils/escapeRegex"
import { getUploadedFiles, removeUploadedFile } from "../utils/files"
import { assertValidObjectId } from "../utils/objectId"
import { computeDiscountPercent } from "../utils/pricing"
import {
  buildImagesFromFiles,
  isLocalUploadFile,
  normalizeProductImages,
  parseImagesField,
  parseRemovedImages
} from "../utils/productImages"
import { generateUniqueSlug } from "../utils/slug"
import {
  adminProductQuerySchema,
  createProductSchema,
  parseRawTags,
  ProductFilters,
  productQuerySchema,
  ProductSort,
  productSuggestionsQuerySchema,
  updateProductSchema
} from "../validators/productValidator"

// La categoría siempre viaja populada en las respuestas de productos
const PRODUCT_POPULATE = { path: "category", select: "name slug" }

// Orden pedido por query (?sort=price) -> orden de Mongo. El _id desempata para que
// la paginación sea estable cuando dos productos comparten el mismo valor.
const SORT_MAP: Record<ProductSort, Record<string, 1 | -1>> = {
  price: { price: 1, _id: 1 },
  "-price": { price: -1, _id: 1 },
  createdAt: { createdAt: 1, _id: 1 },
  "-createdAt": { createdAt: -1, _id: 1 },
  name: { name: 1, _id: 1 }
}

const slugIsTaken = async (slug: string, excludeId?: string): Promise<boolean> => {
  const filter: FilterQuery<Iproduct> = { slug }

  if (excludeId) filter._id = { $ne: excludeId }

  return Boolean(await Product.exists(filter))
}

// Arma el filtro de búsqueda. Devuelve null si la categoría pedida no existe:
// en ese caso la respuesta es una lista vacía (no un error).
const buildProductFilter = async (query: ProductFilters): Promise<FilterQuery<Iproduct> | null> => {
  const { name, q, category, stock, inStock, minPrice, maxPrice, featured, tags } = query

  // Los productos con soft delete nunca aparecen (ni en público ni en el panel por defecto)
  const filter: FilterQuery<Iproduct> = { deletedAt: null }

  if (name) {
    // escapeRegex evita inyección de regex y ReDoS con lo que escribe el usuario
    filter.name = new RegExp(escapeRegex(name), "i")
  }

  // Búsqueda de texto libre con el índice text de name, description y tags
  if (q) {
    filter.$text = { $search: q }
  }

  // stock e inStock se pueden combinar (?stock=0&inStock=true no devuelve nada)
  const stockFilter: { $gt?: number; $eq?: number } = {}

  if (inStock === true) {
    stockFilter.$gt = 0
  }

  if (stock !== undefined) {
    stockFilter.$eq = stock
  }

  if (Object.keys(stockFilter).length > 0) {
    filter.stock = stockFilter
  }

  if (featured !== undefined) {
    filter.featured = featured
  }

  if (minPrice !== undefined || maxPrice !== undefined) {
    const price: { $gte?: number; $lte?: number } = {}

    if (minPrice !== undefined) {
      price.$gte = minPrice
    }

    if (maxPrice !== undefined) {
      price.$lte = maxPrice
    }

    filter.price = price
  }

  // tags=gamer,oferta -> productos que tengan al menos uno de los tags
  if (tags && tags.length > 0) {
    filter.tags = { $in: tags }
  }

  if (category) {
    // Acepta slug, nombre o ObjectId de la categoría
    const categoryDoc = await findCategoryByRef(category)

    if (!categoryDoc) return null

    filter.category = categoryDoc._id
  }

  return filter
}

class productController {
  // GET http://localhost:3000/products?q=&name=&category=&stock=&inStock=&minPrice=&maxPrice=&featured=&tags=&page=&limit=&sort=
  // Solo productos activos y no eliminados, con la categoría populada y paginación
  static getAllProducts = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const query = productQuerySchema.parse(cleanQuery(req.query))
      const filter = await buildProductFilter(query)

      const buildMeta = (total: number) => ({
        page: query.page,
        limit: query.limit,
        total,
        pages: Math.ceil(total / query.limit)
      })

      if (!filter) {
        return res.json({ success: true, data: [], meta: buildMeta(0) })
      }

      // El catálogo público nunca muestra productos inactivos
      filter.active = true

      const skip = (query.page - 1) * query.limit

      const [products, total] = await Promise.all([
        Product.find(filter)
          .populate(PRODUCT_POPULATE)
          .sort(SORT_MAP[query.sort])
          .skip(skip)
          .limit(query.limit)
          .lean(),
        Product.countDocuments(filter)
      ])

      res.json({
        success: true,
        data: products,
        meta: buildMeta(total)
      })
    } catch (error) {
      next(error)
    }
  }

  // GET http://localhost:3000/products/admin/all (solo admin)
  // Lista completa para el panel: incluye inactivos y, con ?includeDeleted=true, los eliminados
  static getAllProductsAdmin = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const query = adminProductQuerySchema.parse(cleanQuery(req.query))
      const filter = await buildProductFilter(query)

      if (!filter) {
        return res.json({ success: true, data: [] })
      }

      // Por defecto el panel no muestra los eliminados; con ?includeDeleted=true sí
      if (req.query.includeDeleted === "true") {
        delete filter.deletedAt
      }

      const products = await Product.find(filter)
        .populate(PRODUCT_POPULATE)
        .sort(query.sort ? SORT_MAP[query.sort] : { createdAt: -1, _id: 1 })
        .lean()

      res.json({
        success: true,
        data: products
      })
    } catch (error) {
      next(error)
    }
  }

  // GET http://localhost:3000/products/suggestions?q=not&limit=6
  // Autocomplete del front: solo productos públicos (activos y no eliminados) que
  // coinciden por nombre o tag. Los que empiezan con lo escrito van primero.
  static getSuggestions = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const { q, limit } = productSuggestionsQuerySchema.parse(cleanQuery(req.query))

      // escapeRegex evita inyección de regex y ReDoS con lo que escribe el usuario
      const startsWith = new RegExp(`^${escapeRegex(q)}`, "i")
      const contains = new RegExp(escapeRegex(q), "i")

      const publicFilter: FilterQuery<Iproduct> = { deletedAt: null, active: true }
      const select = "name slug price discountPrice discountPercent images"

      const [prefixMatches, otherMatches] = await Promise.all([
        Product.find({ ...publicFilter, name: startsWith })
          .select(select)
          .sort({ name: 1 })
          .limit(limit)
          .lean(),
        Product.find({ ...publicFilter, $or: [{ name: contains }, { tags: contains }] })
          .select(select)
          .sort({ name: 1 })
          .limit(limit)
          .lean()
      ])

      // Se juntan ambos resultados sin repetir y se corta en `limit`
      const seen = new Set<string>()

      const suggestions = [...prefixMatches, ...otherMatches]
        .filter((product) => {
          const id = String(product._id)

          if (seen.has(id)) return false

          seen.add(id)

          return true
        })
        .slice(0, limit)
        .map((product) => {
          // Imagen principal: la de menor "order"
          const mainImage = [...(product.images ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[0]

          return {
            id: String(product._id),
            name: product.name,
            slug: product.slug,
            price: product.price,
            discountPrice: product.discountPrice ?? null,
            discountPercent: product.discountPercent ?? 0,
            image: mainImage?.url ?? null
          }
        })

      res.json({
        success: true,
        data: suggestions
      })
    } catch (error) {
      next(error)
    }
  }

  // GET http://localhost:3000/products/:id
  // Ruta pública: solo productos activos y no eliminados
  static getProduct = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const productId = req.params.id as string

      assertValidObjectId(productId)

      const product = await Product.findOne({ _id: productId, deletedAt: null, active: true })
        .populate(PRODUCT_POPULATE)
        .lean()

      if (!product) {
        throw AppError.notFound("Producto no encontrado")
      }

      res.status(200).json({
        success: true,
        data: product
      })
    } catch (error) {
      next(error)
    }
  }

  // GET http://localhost:3000/products/:id/related
  // Ruta pública: hasta RELATED_PRODUCTS_LIMIT productos de la misma categoría
  // y/o con tags en común (ver services/recommendationService). El producto
  // consultado nunca aparece y solo se devuelven productos con stock.
  static getRelated = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const productId = req.params.id as string

      assertValidObjectId(productId)

      const related = await getRelatedProducts(productId)

      res.status(200).json({
        success: true,
        data: related
      })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/products/ (solo admin)
  // multipart: campos + archivos en "img" o "images" (hasta MAX_PRODUCT_IMAGES)
  static addProduct = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    const files = getUploadedFiles(req)

    try {
      const { body } = req

      if (!body?.category || String(body.category).trim() === "") {
        throw AppError.badRequest("La categoría es obligatoria")
      }

      const category = await findCategoryByRef(String(body.category))

      if (!category) {
        throw AppError.badRequest(`La categoría "${String(body.category)}" no existe`)
      }

      const alt = String(body?.alt ?? body?.name ?? "")
      const uploadedImages = buildImagesFromFiles(files, alt, 0)
      const bodyImages = parseImagesField(body?.images) ?? []

      const data = createProductSchema.parse({
        name: body.name,
        description: body.description,
        category: String(category._id),
        stock: body.stock,
        price: body.price,
        discountPrice: body.discountPrice,
        sku: body.sku,
        slug: body.slug,
        tags: body.tags,
        featured: body.featured,
        active: body.active,
        images: [...uploadedImages, ...bodyImages]
      })

      const slug = data.slug ?? (await generateUniqueSlug(data.name, (candidate) => slugIsTaken(candidate)))

      const newProduct = await Product.create({
        name: data.name,
        slug,
        sku: data.sku ?? undefined,
        description: data.description,
        stock: data.stock,
        category: category._id,
        price: data.price,
        discountPrice: data.discountPrice ?? null,
        discountPercent: computeDiscountPercent(data.price, data.discountPrice),
        images: normalizeProductImages(data.images ?? [], data.name),
        tags: data.tags ?? [],
        featured: data.featured ?? false,
        active: data.active ?? true
      })

      const populated = await Product.findById(newProduct._id).populate(PRODUCT_POPULATE).lean()

      res.status(201).json({
        success: true,
        data: populated
      })
    } catch (error) {
      // Si la validación o el guardado fallan, los archivos ya quedaron en /uploads: se borran
      for (const file of files) {
        await removeUploadedFile(file.filename)
      }

      next(error)
    }
  }

  // PATCH http://localhost:3000/products/:id (solo admin)
  // multipart: campos + archivos nuevos en "img" o "images"; "removeImages" con las
  // urls a quitar y "images" (JSON) reemplaza la lista completa de imágenes
  static updateProduct = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    const files = getUploadedFiles(req)

    try {
      const productId = req.params.id as string

      assertValidObjectId(productId)

      const product = await Product.findOne({ _id: productId, deletedAt: null }).lean()

      if (!product) {
        throw AppError.notFound("Producto no encontrado")
      }

      const { body } = req

      // Solo se actualiza lo que llega con valor (los campos vacíos de un form
      // multipart no tienen que pisar el valor guardado)
      const payload: Record<string, unknown> = {}

      for (const field of ["name", "description", "stock", "price", "slug", "featured", "active"] as const) {
        const value = body?.[field]

        if (value !== undefined && value !== "") {
          payload[field] = value
        }
      }

      // SKU y precio de oferta sí se pueden limpiar mandando "" (pasa a null)
      for (const field of ["sku", "discountPrice"] as const) {
        const value = body?.[field]

        if (value === undefined) continue

        payload[field] = value === "" ? null : value
      }

      if (body?.tags !== undefined) {
        payload.tags = parseRawTags(body.tags)
      }

      let categoryId: Types.ObjectId | undefined

      if (body?.category !== undefined && body.category !== "") {
        const category = await findCategoryByRef(String(body.category))

        if (!category) {
          throw AppError.badRequest(`La categoría "${String(body.category)}" no existe`)
        }

        categoryId = category._id

        payload.category = String(category._id)
      }

      // ---- imágenes: reemplazo total, quita de algunas y/o suma de nuevas ----
      const previousImages: IProductImage[] = product.images ?? []
      const removeList = parseRemovedImages(body?.removeImages)
      const replacement = parseImagesField(body?.images)
      const alt = String(body?.alt ?? product.name)
      const uploadedImages = buildImagesFromFiles(files, alt, 0)

      let nextImages: IProductImage[] | undefined

      if (replacement !== undefined) {
        nextImages = normalizeProductImages([...replacement, ...uploadedImages], alt)
      } else if (removeList.length > 0 || uploadedImages.length > 0) {
        const kept = previousImages.filter((image) => !removeList.includes(image.url))

        nextImages = normalizeProductImages([...kept, ...uploadedImages], alt)
      }

      if (nextImages && nextImages.length > MAX_PRODUCT_IMAGES) {
        throw AppError.badRequest(`Un producto no puede tener más de ${MAX_PRODUCT_IMAGES} imágenes`)
      }

      if (Object.keys(payload).length === 0 && nextImages === undefined) {
        throw AppError.badRequest("No se enviaron campos para actualizar")
      }

      const data = updateProductSchema.parse(payload)

      // El precio de oferta se valida contra el precio final (el nuevo o el guardado)
      const nextPrice = data.price ?? product.price
      const nextDiscountPrice =
        data.discountPrice !== undefined ? data.discountPrice : (product.discountPrice ?? null)

      if (nextDiscountPrice !== null && nextDiscountPrice >= nextPrice) {
        throw AppError.badRequest("El precio de oferta debe ser menor que el precio")
      }

      const update: Record<string, unknown> = {
        ...data,
        discountPercent: computeDiscountPercent(nextPrice, nextDiscountPrice)
      }

      if (categoryId) {
        update.category = categoryId
      }

      if (nextImages) {
        update.images = nextImages
      }

      const updatedProduct = await Product.findByIdAndUpdate(productId, update, {
        new: true,
        runValidators: true
      })
        .populate(PRODUCT_POPULATE)
        .lean()

      if (!updatedProduct) {
        throw AppError.notFound("Producto no encontrado")
      }

      // Se borran del disco los archivos locales que el producto ya no usa
      const keptUrls = new Set((nextImages ?? previousImages).map((image) => image.url))
      const urlsToRemove = new Set<string>([
        ...removeList,
        ...previousImages.map((image) => image.url).filter((url) => !keptUrls.has(url))
      ])

      for (const url of urlsToRemove) {
        if (isLocalUploadFile(url) && !keptUrls.has(url)) {
          await removeUploadedFile(url)
        }
      }

      res.json({
        success: true,
        data: updatedProduct
      })
    } catch (error) {
      for (const file of files) {
        await removeUploadedFile(file.filename)
      }

      next(error)
    }
  }

  // PATCH http://localhost:3000/products/:id/restore (solo admin)
  // Deshace el soft delete
  static restoreProduct = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const productId = req.params.id as string

      assertValidObjectId(productId)

      const restoredProduct = await Product.findByIdAndUpdate(
        productId,
        { deletedAt: null, active: true },
        { new: true }
      )
        .populate(PRODUCT_POPULATE)
        .lean()

      if (!restoredProduct) {
        throw AppError.notFound("Producto no encontrado")
      }

      res.json({
        success: true,
        data: restoredProduct
      })
    } catch (error) {
      next(error)
    }
  }

  // DELETE http://localhost:3000/products/:id (solo admin)
  // Soft delete por defecto: marca deletedAt = ahora y desactiva el producto; el
  // documento y las imágenes se conservan para poder restaurarlo (PATCH /:id/restore).
  // Con ?hard=true se borra el documento físico y los archivos locales de /uploads.
  static deleteProduct = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const productId = req.params.id as string

      assertValidObjectId(productId)

      if (req.query.hard === "true") {
        const deletedProduct = await Product.findByIdAndDelete(productId).lean()

        if (!deletedProduct) {
          throw AppError.notFound("Producto no encontrado")
        }

        for (const image of deletedProduct.images ?? []) {
          if (isLocalUploadFile(image.url)) {
            await removeUploadedFile(image.url)
          }
        }

        // Sin el producto, sus reseñas y los favoritos que lo apuntan quedan huérfanos
        await Promise.all([
          Review.deleteMany({ product: productId }),
          User.updateMany({ favorites: productId }, { $pull: { favorites: productId } }),
          // Los carritos también guardan referencias al producto
          Cart.updateMany(
            { "items.product": productId },
            { $pull: { items: { product: new Types.ObjectId(productId) } } }
          )
        ])

        return res.json({
          success: true,
          data: deletedProduct
        })
      }

      const deletedProduct = await Product.findOneAndUpdate(
        { _id: productId, deletedAt: null },
        { deletedAt: new Date(), active: false },
        { new: true }
      )
        .populate(PRODUCT_POPULATE)
        .lean()

      if (!deletedProduct) {
        throw AppError.notFound("Producto no encontrado")
      }

      res.json({
        success: true,
        data: deletedProduct
      })
    } catch (error) {
      next(error)
    }
  }
}

export default productController
