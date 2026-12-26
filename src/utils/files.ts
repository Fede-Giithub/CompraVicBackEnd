import fs from "node:fs"
import path from "node:path"
import { Request } from "express"
import { UPLOADS_DIR } from "../config/paths"
import { NO_IMAGE_FILENAME } from "../constants"

// Multer deja los archivos en req.file (single) o en req.files (array u objeto de campos).
// Acá se normaliza a un solo array, respetando el orden de los campos "img" y "images".
export const getUploadedFiles = (req: Request): Express.Multer.File[] => {
  const files = req.files

  if (!files) return []

  if (Array.isArray(files)) return files

  const byField = files as Record<string, Express.Multer.File[]>

  return [...(byField.img ?? []), ...(byField.images ?? [])]
}

// Borra un archivo de /uploads de forma segura (nunca lanza error).
// Se usa al reemplazar la imagen de un producto o al eliminarlo,
// para no dejar archivos huérfanos en el disco.
export const removeUploadedFile = async (filename?: string | null): Promise<void> => {
  if (!filename || filename === NO_IMAGE_FILENAME) return

  // path.basename evita que un filename malicioso salga de la carpeta uploads
  const filePath = path.join(UPLOADS_DIR, path.basename(filename))

  try {
    await fs.promises.rm(filePath, { force: true })
  } catch (e) {
    console.error(`⚠️  No se pudo borrar el archivo ${filePath}:`, (e as Error).message)
  }
}
