import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import multer from "multer"
import env from "../config/env"
import { UPLOADS_DIR } from "../config/paths"
import AppError from "../errors/AppError"
import { MAX_PRODUCT_IMAGES } from "../constants"

// La carpeta tiene que existir antes de que multer intente escribir
fs.mkdirSync(UPLOADS_DIR, { recursive: true })

const ALLOWED_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"])

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR)
  },
  filename: (_req, file, cb) => {
    const name = `${Date.now()}-${crypto.randomUUID()}`
    cb(null, name + path.extname(file.originalname).toLowerCase())
  }
})

const fileFilter = (
  _req: Express.Request,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback
) => {
  const extension = path.extname(file.originalname).toLowerCase()

  // SVG bloqueado a propósito: puede contener scripts y se sirve desde /uploads
  const isAllowedMime = file.mimetype.startsWith("image/") && file.mimetype !== "image/svg+xml"

  if (!isAllowedMime || !ALLOWED_EXTENSIONS.has(extension)) {
    console.warn(`⛔ Archivo rechazado: ${file.mimetype} (${extension})`)
    return cb(new AppError(400, "Solo se permiten imágenes jpg, jpeg, png, webp, gif o avif"))
  }

  cb(null, true)
}

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: env.MAX_UPLOAD_MB * 1024 * 1024,
    // Un producto puede tener hasta MAX_PRODUCT_IMAGES imágenes; las rutas que
    // usan upload.single() siguen aceptando un solo archivo por campo
    files: MAX_PRODUCT_IMAGES,
    fields: 20,
    fieldSize: 1024 * 1024
  }
})

export default upload
