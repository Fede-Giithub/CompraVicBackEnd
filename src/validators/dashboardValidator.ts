import { z } from "zod"

// ---- Dashboard de métricas de negocio (Fase 3 / Etapa 3C) ----

// Rango por defecto: últimos 30 días (incluyendo hoy). El máximo es de 366 días
// porque salesByDay devuelve un bucket por día: un rango enorme solo infla la
// respuesta sin aportar nada a la gráfica.
export const DEFAULT_DASHBOARD_RANGE_DAYS = 30
export const MAX_DASHBOARD_RANGE_DAYS = 366

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/

// Los query params llegan como string. Las fechas "solo día" (2026-01-31) se
// interpretan en UTC: para `to` se toma el final del día, así el día elegido
// queda incluido completo (new Date("2026-01-31") daría la medianoche y dejaría
// afuera los pedidos de ese día).
const toDate = (value: unknown, endOfDay: boolean): unknown => {
  if (typeof value !== "string") return value

  const trimmed = value.trim()

  if (trimmed === "") return value

  const iso = DATE_ONLY_REGEX.test(trimmed)
    ? `${trimmed}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`
    : trimmed

  const parsed = new Date(iso)

  return Number.isNaN(parsed.getTime()) ? value : parsed
}

const fromField = z.preprocess(
  (value) => toDate(value, false),
  z.date("La fecha from no es válida (usar formato ISO, ej: 2026-01-31)").optional()
)

const toField = z.preprocess(
  (value) => toDate(value, true),
  z.date("La fecha to no es válida (usar formato ISO, ej: 2026-01-31)").optional()
)

// GET /admin/dashboard?from=&to=
export const dashboardQuerySchema = z.object({
  from: fromField,
  to: toField
})

export type DashboardQuery = z.infer<typeof dashboardQuerySchema>
