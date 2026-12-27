// Validación de los pagos online (Fase 2 / Paso 2C: Mercado Pago Checkout Pro)

import { z } from "zod"

// POST /payments/preference -> { orderId }
// El id de Mongo se valida además con assertValidObjectId en el controller
export const createPreferenceSchema = z.object({
  orderId: z
    .string("El orderId es obligatorio")
    .trim()
    .min(1, "El orderId es obligatorio")
    .max(64, "El orderId no es válido")
})

export type CreatePreferenceInput = z.infer<typeof createPreferenceSchema>
