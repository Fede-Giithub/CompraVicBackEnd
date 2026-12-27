import { z } from "zod"
import { booleanField, limitField, pageField } from "../utils/zodFields"

// ---- Gestión de usuarios del panel de administración (Fase 3 / Etapa 3B) ----

export const USER_ROLES = ["user", "admin"] as const

// GET /admin/users?q=&role=&active=&page=&limit=
export const adminUsersQuerySchema = z.object({
  // Busca por email o nombre (sin distinguir mayúsculas)
  q: z.string().trim().max(100, "La búsqueda es demasiado larga").optional(),
  role: z.enum(USER_ROLES, "El rol debe ser user o admin").optional(),
  active: booleanField(z.boolean("El filtro active debe ser verdadero o falso").optional()),
  page: pageField,
  limit: limitField
})

// PATCH /admin/users/:id/status -> { active }
export const updateUserStatusSchema = z.object({
  active: booleanField(z.boolean("El campo active es obligatorio y debe ser verdadero o falso"))
})

// PATCH /admin/users/:id/role -> { role }
export const updateUserRoleSchema = z.object({
  role: z.enum(USER_ROLES, "El rol debe ser user o admin")
})

export type AdminUsersQuery = z.infer<typeof adminUsersQuerySchema>
export type UpdateUserStatusInput = z.infer<typeof updateUserStatusSchema>
export type UpdateUserRoleInput = z.infer<typeof updateUserRoleSchema>
