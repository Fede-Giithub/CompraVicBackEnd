// Carga y validación centralizada de variables de entorno.
// IMPORTANTE: este módulo debe importarse PRIMERO en index.ts (y en cualquier
// archivo que lea process.env) para que dotenv se ejecute antes que el resto.
import dotenv from "dotenv"
import fs from "node:fs"
import path from "node:path"
import { z } from "zod"

// Buscamos el .env en las ubicaciones posibles según desde dónde se ejecute
// (ts-node-dev corre desde src/, la build corre desde dist/)
const envCandidates = [
  path.resolve(__dirname, "../.env"), // dev: src/.env | build: dist/.env
  path.resolve(__dirname, "../../src/.env"), // build: src/.env
  path.resolve(process.cwd(), "src/.env"),
  path.resolve(process.cwd(), ".env")
]

const envFile = envCandidates.find((candidate) => fs.existsSync(candidate))

if (envFile) {
  dotenv.config({ path: envFile, quiet: true })
} else {
  console.warn("⚠️  No se encontró archivo .env, se usan las variables de entorno del sistema")
}

// Una variable presente pero vacía (ej: EMAIL_USER=) se trata como "no definida":
// así un .env a medio completar no rompe el arranque
const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value

const optionalString = z.preprocess(emptyToUndefined, z.string().trim().min(1).optional())

const stringWithDefault = (defaultValue: string) =>
  z.preprocess(emptyToUndefined, z.string().trim().min(1).default(defaultValue))

// Numéricos: si la variable no existe o está vacía se usa el valor por defecto
const numberEnv = (defaultValue: number) => (value: unknown) =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "")
    ? defaultValue
    : value

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).catch("development"),
  PORT: z.preprocess(numberEnv(3000), z.coerce.number().int().min(1).max(65535)),

  URI_DB: z.string().trim().min(1, "URI_DB es obligatoria"),

  JWT_SECRET: z.string().min(16, "JWT_SECRET debe tener al menos 16 caracteres"),
  JWT_EXPIRES_IN: stringWithDefault("1h"),

  OPENROUTER_API_KEY: optionalString,
  OPENROUTER_MODEL: stringWithDefault("nvidia/nemotron-3-super-120b-a12b:free"),

  EMAIL_USER: optionalString,
  EMAIL_PASS: optionalString,

  // Lista separada por comas: "http://localhost:5173,https://mitienda.com"
  // Si no se define, se permite cualquier origen (útil en desarrollo).
  CORS_ORIGINS: optionalString,

  // URL del frontend: se usa para armar el enlace del mail de recuperación de
  // contraseña (<FRONTEND_URL>/reset-password?token=...)
  FRONTEND_URL: stringWithDefault("http://localhost:5173"),

  MAX_UPLOAD_MB: z.preprocess(numberEnv(5), z.coerce.number().positive().max(50)),
  JSON_BODY_LIMIT: stringWithDefault("1mb"),

  AUTH_RATE_LIMIT_MAX: z.preprocess(numberEnv(10), z.coerce.number().int().positive()),
  AUTH_RATE_LIMIT_WINDOW_MINUTES: z.preprocess(numberEnv(15), z.coerce.number().positive()),
  EMAIL_RATE_LIMIT_MAX: z.preprocess(numberEnv(5), z.coerce.number().int().positive()),
  EMAIL_RATE_LIMIT_WINDOW_MINUTES: z.preprocess(numberEnv(60), z.coerce.number().positive()),
  AI_RATE_LIMIT_MAX: z.preprocess(numberEnv(5), z.coerce.number().int().positive()),
  AI_RATE_LIMIT_WINDOW_MINUTES: z.preprocess(numberEnv(5), z.coerce.number().positive()),
  COUPON_RATE_LIMIT_MAX: z.preprocess(numberEnv(60), z.coerce.number().int().positive()),
  COUPON_RATE_LIMIT_WINDOW_MINUTES: z.preprocess(numberEnv(15), z.coerce.number().positive())
})

const parsed = envSchema.safeParse(process.env)

if (!parsed.success) {
  console.error("❌ Configuración de entorno inválida. Revisá tu archivo .env:")
  for (const issue of parsed.error.issues) {
    console.error(`   - ${issue.path.join(".")}: ${issue.message}`)
  }
  process.exit(1)
}

const env = {
  ...parsed.data,
  isProd: parsed.data.NODE_ENV === "production",
  corsOrigins: (parsed.data.CORS_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  emailConfigured: Boolean(parsed.data.EMAIL_USER && parsed.data.EMAIL_PASS),
  aiConfigured: Boolean(parsed.data.OPENROUTER_API_KEY)
}

export type Env = typeof env

export default env
