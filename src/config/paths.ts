import path from "node:path"

// __dirname apunta a src/config en desarrollo y a dist/config en la build,
// por lo que "../../" siempre resuelve a la raíz del proyecto.
export const ROOT_DIR = path.resolve(__dirname, "../..")
export const UPLOADS_DIR = path.join(ROOT_DIR, "uploads")
export const LOGS_DIR = path.join(ROOT_DIR, "logs")
