// Validación de las direcciones de envío del usuario (Fase 3 / Etapa 3A)

import { z } from "zod"

const requiredText = (label: string, max: number) =>
  z
    .string(`El campo ${label} debe ser texto`)
    .trim()
    .min(1, `El campo ${label} es obligatorio`)
    .max(max, `El campo ${label} no puede superar los ${max} caracteres`)

const optionalText = (label: string, max: number) =>
  z
    .string(`El campo ${label} debe ser texto`)
    .trim()
    .max(max, `El campo ${label} no puede superar los ${max} caracteres`)

// POST /users/me/addresses
export const addressSchema = z.object({
  alias: requiredText("alias", 50),
  street: requiredText("street", 120),
  number: requiredText("number", 20),
  // Departamento / piso / unidad: opcional
  apartment: optionalText("apartment", 20).optional(),
  postalCode: requiredText("postalCode", 20),
  city: requiredText("city", 60),
  province: requiredText("province", 60),
  isDefault: z.boolean("El campo isDefault debe ser verdadero o falso").optional()
})

// PATCH /users/me/addresses/:addressId -> solo los campos enviados
export const updateAddressSchema = addressSchema.partial().refine(
  (data) => Object.keys(data).length > 0,
  {
    message: "No se enviaron campos para actualizar",
    path: ["alias"]
  }
)

export type AddressInput = z.infer<typeof addressSchema>
export type UpdateAddressInput = z.infer<typeof updateAddressSchema>
