import { NextFunction, Request, Response } from "express"
import { FilterQuery, Types } from "mongoose"
import AppError from "../errors/AppError"
import Icategory from "../interfaces/Icategory"
import Category from "../model/CategoryModel"
import Product from "../model/ProductModel"
import { escapeRegex } from "../utils/escapeRegex"
import { removeUploadedFile } from "../utils/files"
import { assertValidObjectId } from "../utils/objectId"
import { isLocalUploadFile } from "../utils/productImages"
import { generateUniqueSlug } from "../utils/slug"
import { createCategorySchema, updateCategorySchema } from "../validators/categoryValidator"

const OBJECT_ID_REGEX = /^[a-f\d]{24}$/i

export interface CategoryRef {
  _id: Types.ObjectId
  name: string
  slug: string
}

// Cuenta productos por categoría. Los productos con soft delete nunca se cuentan.
const countProductsByCategory = async (onlyActive: boolean): Promise<Map<string, number>> => {
  const match: Record<string, unknown> = { deletedAt: null }

  if (onlyActive) match.active = true

  const rows = await Product.aggregate<{ _id: unknown; count: number }>([
    { $match: match },
    { $group: { _id: "$category", count: { $sum: 1 } } }
  ])

  return new Map(rows.map((row) => [String(row._id), row.count]))
}

const isSlugTaken = async (slug: string, excludeId?: string): Promise<boolean> => {
  const filter: FilterQuery<Icategory> = { slug }

  if (excludeId) filter._id = { $ne: excludeId }

  return Boolean(await Category.exists(filter))
}

// Busca una categoría por ObjectId, slug o nombre exacto (en ese orden).
// Se usa para aceptar tanto el id que manda el admin como un slug/nombre legible.
export const findCategoryByRef = async (value: string): Promise<CategoryRef | null> => {
  const trimmed = value.trim()

  if (!trimmed) return null

  const or: Record<string, unknown>[] = [
    { slug: trimmed.toLowerCase() },
    { name: new RegExp(`^${escapeRegex(trimmed)}$`, "i") }
  ]

  if (OBJECT_ID_REGEX.test(trimmed)) or.push({ _id: trimmed })

  return Category.findOne({ $or: or } as FilterQuery<Icategory>).select("_id name slug").lean()
}

// Valida que la categoría padre exista y que no se generen ciclos en el árbol
const assertParentIsValid = async (parentId: string, childId?: string): Promise<void> => {
  assertValidObjectId(parentId, "El id de la categoría padre no es válido")

  if (childId && parentId === childId) {
    throw AppError.badRequest("Una categoría no puede ser su propia categoría padre")
  }

  const parent = await Category.findById(parentId).select("parent").lean()

  if (!parent) {
    throw AppError.badRequest("La categoría padre no existe")
  }

  if (!childId) return

  // Se camina hacia arriba: la nueva padre no puede ser descendiente de esta categoría
  let current = parent.parent ? String(parent.parent) : null
  let steps = 0

  while (current && steps < 50) {
    if (current === childId) {
      throw AppError.badRequest("La categoría padre no puede ser una subcategoría de esta categoría")
    }

    const parentOfCurrent = await Category.findById(current).select("parent").lean()

    current = parentOfCurrent?.parent ? String(parentOfCurrent.parent) : null
    steps += 1
  }
}

const withProductCount = (category: Icategory, counts: Map<string, number>) => ({
  ...category,
  productCount: counts.get(String((category as { _id?: unknown })._id)) ?? 0
})

class categoryController {
  // GET http://localhost:3000/categories (público)
  // Solo categorías activas, con la cantidad de productos activos de cada una
  static getCategories = async (
    _req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const [categories, counts] = await Promise.all([
        Category.find({ active: true }).sort({ order: 1, name: 1 }).lean(),
        countProductsByCategory(true)
      ])

      res.json({
        success: true,
        data: categories.map((category) => withProductCount(category, counts))
      })
    } catch (error) {
      next(error)
    }
  }

  // GET http://localhost:3000/categories/admin/all (solo admin)
  // Incluye categorías inactivas y el total de productos (activos o no)
  static getAllCategoriesAdmin = async (
    _req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const [categories, counts] = await Promise.all([
        Category.find().sort({ order: 1, name: 1 }).lean(),
        countProductsByCategory(false)
      ])

      res.json({
        success: true,
        data: categories.map((category) => withProductCount(category, counts))
      })
    } catch (error) {
      next(error)
    }
  }

  // GET http://localhost:3000/categories/:id (público)
  // Acepta el ObjectId o el slug de la categoría
  static getCategory = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const ref = req.params.id as string

      const filter = OBJECT_ID_REGEX.test(ref)
        ? { _id: ref, active: true }
        : { slug: ref.toLowerCase(), active: true }

      const category = await Category.findOne(filter).lean()

      if (!category) {
        throw AppError.notFound("Categoría no encontrada")
      }

      const counts = await countProductsByCategory(true)

      res.json({
        success: true,
        data: withProductCount(category, counts)
      })
    } catch (error) {
      next(error)
    }
  }

  // POST http://localhost:3000/categories (solo admin)
  static addCategory = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const { body, file } = req

      const data = createCategorySchema.parse({
        name: body?.name,
        slug: body?.slug,
        description: body?.description,
        image: file?.filename ?? body?.image,
        parent: body?.parent === "" ? null : body?.parent,
        order: body?.order,
        active: body?.active
      })

      if (data.parent) {
        await assertParentIsValid(data.parent)
      }

      if (data.slug && (await isSlugTaken(data.slug))) {
        throw AppError.conflict(`Ya existe una categoría con el slug "${data.slug}"`)
      }

      const slug = data.slug ?? (await generateUniqueSlug(data.name, (candidate) => isSlugTaken(candidate)))

      const category = await Category.create({
        name: data.name,
        slug,
        description: data.description ?? "",
        image: data.image ?? "",
        parent: data.parent ?? null,
        order: data.order ?? 0,
        active: data.active ?? true
      })

      res.status(201).json({
        success: true,
        data: category
      })
    } catch (error) {
      // Si falla la validación o el guardado, el archivo subido no debe quedar huérfano
      if (req.file) {
        await removeUploadedFile(req.file.filename)
      }

      next(error)
    }
  }

  // PATCH http://localhost:3000/categories/:id (solo admin)
  static updateCategory = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const categoryId = req.params.id as string

      assertValidObjectId(categoryId)

      const category = await Category.findById(categoryId).lean()

      if (!category) {
        throw AppError.notFound("Categoría no encontrada")
      }

      const { body } = req

      const payload: Record<string, unknown> = {}

      // Los campos vacíos de un form multipart no pisan el valor guardado
      for (const field of ["name", "description", "order", "active", "slug", "image"] as const) {
        const value = body?.[field]

        if (value !== undefined && value !== "") {
          payload[field] = value
        }
      }

      // parent "" limpia la categoría padre (pasa a ser categoría raíz)
      if (body?.parent !== undefined) {
        payload.parent = body.parent === "" ? null : body.parent
      }

      if (req.file) {
        payload.image = req.file.filename
      }

      if (Object.keys(payload).length === 0) {
        throw AppError.badRequest("No se enviaron campos para actualizar")
      }

      const data = updateCategorySchema.parse(payload)

      if (data.slug && (await isSlugTaken(data.slug, categoryId))) {
        throw AppError.conflict(`Ya existe una categoría con el slug "${data.slug}"`)
      }

      if (data.parent) {
        await assertParentIsValid(data.parent, categoryId)
      }

      const updatedCategory = await Category.findByIdAndUpdate(categoryId, data, {
        new: true,
        runValidators: true
      })

      if (!updatedCategory) {
        throw AppError.notFound("Categoría no encontrada")
      }

      // La imagen anterior quedaba huérfana en /uploads
      if (req.file && category.image && category.image !== req.file.filename && isLocalUploadFile(category.image)) {
        await removeUploadedFile(category.image)
      }

      res.json({
        success: true,
        data: updatedCategory
      })
    } catch (error) {
      if (req.file) {
        await removeUploadedFile(req.file.filename)
      }

      next(error)
    }
  }

  // DELETE http://localhost:3000/categories/:id (solo admin)
  static deleteCategory = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const categoryId = req.params.id as string

      assertValidObjectId(categoryId)

      const category = await Category.findById(categoryId).lean()

      if (!category) {
        throw AppError.notFound("Categoría no encontrada")
      }

      // No se borra una categoría que tenga productos o subcategorías:
      // primero hay que reasignarlos para no dejar referencias colgadas
      const productsCount = await Product.countDocuments({ category: category._id, deletedAt: null })

      if (productsCount > 0) {
        throw AppError.conflict(
          `No se puede eliminar la categoría: tiene ${productsCount} producto(s) asociado(s)`
        )
      }

      const childrenCount = await Category.countDocuments({ parent: category._id })

      if (childrenCount > 0) {
        throw AppError.conflict(
          `No se puede eliminar la categoría: tiene ${childrenCount} subcategoría(s) asociada(s)`
        )
      }

      await Category.findByIdAndDelete(categoryId)

      if (category.image && isLocalUploadFile(category.image)) {
        await removeUploadedFile(category.image)
      }

      res.json({
        success: true,
        data: category
      })
    } catch (error) {
      next(error)
    }
  }
}

export default categoryController
