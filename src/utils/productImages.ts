import AppError from "../errors/AppError"
import { IProductImage } from "../interfaces/Iproduct"

// Las imágenes subidas por multer se guardan con el nombre del archivo (se sirven
// desde /uploads). Las externas (http/https) se guardan con la URL completa.
export const isLocalUploadFile = (url: string): boolean => {
  return !/^https?:\/\//i.test(url)
}

// Archivos que dejó multer en la request -> array de imágenes del producto.
// Se usa tanto en create (desde 0) como en update (se agregan al final).
export const buildImagesFromFiles = (
  files: Express.Multer.File[],
  alt: string,
  startOrder = 0
): IProductImage[] => {
  return files.map((file, index) => ({
    url: file.filename,
    alt: (alt ?? "").trim(),
    order: startOrder + index
  }))
}

// El campo "images" puede venir como JSON (multipart) o como array (JSON body).
// Acepta strings ("url") o el objeto completo ({ url, alt, order }).
export const parseImagesField = (value: unknown): IProductImage[] | undefined => {
  if (value === undefined || value === null) return undefined

  let raw: unknown = value

  if (typeof value === "string") {
    const trimmed = value.trim()

    if (trimmed === "") return undefined

    try {
      raw = JSON.parse(trimmed)
    } catch {
      throw AppError.badRequest("El campo images debe ser un JSON válido")
    }
  }

  if (!Array.isArray(raw)) {
    throw AppError.badRequest("El campo images debe ser una lista de imágenes")
  }

  return raw.map((item, index) => {
    if (typeof item === "string") {
      return { url: item.trim(), alt: "", order: index }
    }

    const obj = (item ?? {}) as { url?: unknown; alt?: unknown; order?: unknown }

    return {
      url: typeof obj.url === "string" ? obj.url.trim() : "",
      alt: typeof obj.alt === "string" ? obj.alt.trim() : "",
      order: typeof obj.order === "number" ? obj.order : index
    }
  })
}

// Lista de URLs de imágenes a quitar de un producto: JSON array o lista separada por comas
export const parseRemovedImages = (value: unknown): string[] => {
  const toList = (items: unknown[]): string[] =>
    items
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean)

  if (value === undefined || value === null) return []

  if (Array.isArray(value)) return toList(value)

  if (typeof value === "string") {
    const trimmed = value.trim()

    if (trimmed === "") return []

    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed)
        if (Array.isArray(parsed)) return toList(parsed)
      } catch {
        // si no es JSON válido se interpreta como lista separada por comas
      }
    }

    return toList(trimmed.split(","))
  }

  return []
}

// Normaliza el orden y completa el alt vacío con el nombre del producto
export const normalizeProductImages = (images: IProductImage[], fallbackAlt: string): IProductImage[] => {
  return images.map((image, index) => ({
    url: image.url,
    alt: image.alt?.trim() ? image.alt.trim() : fallbackAlt,
    order: index
  }))
}
