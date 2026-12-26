// src/config/logger.ts
import fs from "node:fs"
import path from "node:path"
import morgan from "morgan"
import { LOGS_DIR } from "./paths"

// Crear carpeta /logs si no existe
fs.mkdirSync(LOGS_DIR, { recursive: true })

let currentDate = ""
let stream: fs.WriteStream | null = null

const getLogStream = (): fs.WriteStream => {
  const date = new Date().toISOString().slice(0, 10) // YYYY-MM-DD

  // Rota el archivo cuando cambia el día, sin necesidad de reiniciar el proceso
  if (!stream || date !== currentDate) {
    stream?.end()
    currentDate = date
    stream = fs.createWriteStream(path.join(LOGS_DIR, `access-${date}.log`), { flags: "a" })
  }

  return stream
}

// Formato: IP, método, ruta, status y tiempo de respuesta
const logger = morgan(":remote-addr :method :url :status :res[content-length] - :response-time ms", {
  stream: { write: (line: string) => getLogStream().write(line) }
})

export default logger
