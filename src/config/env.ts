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

// URL http(s) con valor por defecto (APP_BASE_URL, FRONTEND_URL)
const urlWithDefault = (defaultValue: string) =>
  z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .min(1)
      .refine((value) => /^https?:\/\//i.test(value), "Debe ser una URL http:// o https://")
      .default(defaultValue)
  )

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
  // OJO: los modelos ":free" de OpenRouter se dan de baja seguido. Si el
  // asistente empieza a responder 503, revisar el catálogo y actualizar esta
  // variable (o definir OPENROUTER_MODEL en el .env)
  OPENROUTER_MODEL: stringWithDefault("nvidia/nemotron-3.5-lightning:free"),

  EMAIL_USER: optionalString,
  EMAIL_PASS: optionalString,

  // Lista separada por comas: "http://localhost:5173,https://mitienda.com"
  // Si no se define, se permite cualquier origen (útil en desarrollo).
  CORS_ORIGINS: optionalString,

  MAX_UPLOAD_MB: z.preprocess(numberEnv(5), z.coerce.number().positive().max(50)),
  JSON_BODY_LIMIT: stringWithDefault("1mb"),

  // Envío de las órdenes (Fase 2 / Paso 2B): monto fijo y desde qué subtotal es
  // gratis. Un 0 en FREE_SHIPPING_THRESHOLD significa envío siempre gratis.
  SHIPPING_FLAT_COST: z.preprocess(numberEnv(1500), z.coerce.number().min(0)),
  FREE_SHIPPING_THRESHOLD: z.preprocess(numberEnv(50000), z.coerce.number().min(0)),

  // Pagos online (Fase 2 / Paso 2C): Mercado Pago Checkout Pro.
  // Sin MP_ACCESS_TOKEN los endpoints de /payments responden 503 y las
  // notificaciones del webhook se ignoran (la app arranca igual).
  MP_ACCESS_TOKEN: optionalString,
  // Secreto de la firma del webhook (Tus integraciones > Webhooks). Si no se
  // define, la firma no se valida (solo aceptable en desarrollo: el estado
  // real del pago siempre se consulta a la API de Mercado Pago).
  MP_WEBHOOK_SECRET: optionalString,
  // URL pública de este backend: se usa en notification_url (.../payments/webhook)
  // y para armar la URL absoluta de las imágenes de los ítems.
  APP_BASE_URL: urlWithDefault("http://localhost:3000"),
  // URL del frontend: se usa para armar el enlace del mail de recuperación de
  // contraseña (<FRONTEND_URL>/reset-password?token=...) y para la vuelta del
  // comprador después de pagar en Mercado Pago (back_urls)
  FRONTEND_URL: urlWithDefault("http://localhost:5173"),

  AUTH_RATE_LIMIT_MAX: z.preprocess(numberEnv(10), z.coerce.number().int().positive()),
  AUTH_RATE_LIMIT_WINDOW_MINUTES: z.preprocess(numberEnv(15), z.coerce.number().positive()),
  EMAIL_RATE_LIMIT_MAX: z.preprocess(numberEnv(5), z.coerce.number().int().positive()),
  EMAIL_RATE_LIMIT_WINDOW_MINUTES: z.preprocess(numberEnv(60), z.coerce.number().positive()),
  AI_RATE_LIMIT_MAX: z.preprocess(numberEnv(5), z.coerce.number().int().positive()),
  AI_RATE_LIMIT_WINDOW_MINUTES: z.preprocess(numberEnv(5), z.coerce.number().positive()),
  // Límite por sesión de chat + IP (Fase 4 / Etapa 4A): más permisivo que el
  // límite por IP, pero acota cuántos mensajes puede mandar una misma conversación
  AI_SESSION_RATE_LIMIT_MAX: z.preprocess(numberEnv(10), z.coerce.number().int().positive()),
  AI_SESSION_RATE_LIMIT_WINDOW_MINUTES: z.preprocess(numberEnv(5), z.coerce.number().positive()),
  COUPON_RATE_LIMIT_MAX: z.preprocess(numberEnv(60), z.coerce.number().int().positive()),
  COUPON_RATE_LIMIT_WINDOW_MINUTES: z.preprocess(numberEnv(15), z.coerce.number().positive()),
  // Copiloto de IA del panel (Fase 4 / Etapa 4C): límite por admin para
  // /admin/ai/generate-product-copy (cada llamada gasta tokens del modelo)
  ADMIN_AI_RATE_LIMIT_MAX: z.preprocess(numberEnv(20), z.coerce.number().int().positive()),
  ADMIN_AI_RATE_LIMIT_WINDOW_MINUTES: z.preprocess(numberEnv(5), z.coerce.number().positive())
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
  aiConfigured: Boolean(parsed.data.OPENROUTER_API_KEY),
  mercadoPagoConfigured: Boolean(parsed.data.MP_ACCESS_TOKEN),
  // Sin la barra final para poder componer URLs sin duplicar "/"
  appBaseUrl: parsed.data.APP_BASE_URL.replace(/\/+$/, ""),
  frontendUrl: parsed.data.FRONTEND_URL.replace(/\/+$/, "")
}

export type Env = typeof env

export default env
