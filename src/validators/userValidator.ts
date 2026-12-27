import { z } from "zod"

// Los mails se normalizan (sin espacios y en minúsculas) para evitar duplicados
// del tipo "Pepe@mail.com" / "pepe@mail.com"
const emailSchema = z.preprocess(
  (value) => (typeof value === "string" ? value.trim() : value),
  z
    .email("El email no es válido")
    .max(120, "El email es demasiado largo")
    .transform((value) => value.toLowerCase())
)

// Se aplica SOLO en el registro: los usuarios ya existentes pueden tener
// contraseñas más cortas y tienen que poder seguir logueándose.
const passwordSchema = z
  .string("La contraseña es obligatoria")
  .min(8, "La contraseña debe tener al menos 8 caracteres")
  .max(72, "La contraseña no puede superar los 72 caracteres")
  .regex(/[A-Za-z]/, "La contraseña debe incluir al menos una letra")
  .regex(/[0-9]/, "La contraseña debe incluir al menos un número")

export const registerUserSchema = z.object({
  email: emailSchema,
  password: passwordSchema
})

export const loginUserSchema = z.object({
  email: emailSchema,
  password: z
    .string("La contraseña es obligatoria")
    .min(1, "La contraseña es obligatoria")
    .max(72, "La contraseña no puede superar los 72 caracteres")
})

// ---- Perfil, contraseña y recuperación (Fase 3 / Etapa 3A) ----

// PATCH /auth/me -> { name?, phone? }
export const updateProfileSchema = z
  .object({
    name: z
      .string("El nombre debe ser texto")
      .trim()
      .max(80, "El nombre no puede superar los 80 caracteres")
      .optional(),
    phone: z
      .string("El teléfono debe ser texto")
      .trim()
      .max(30, "El teléfono no puede superar los 30 caracteres")
      .regex(
        /^[0-9+\-\s()]*$/,
        "El teléfono solo puede tener números, espacios, +, - y paréntesis"
      )
      .optional()
  })
  .refine((data) => data.name !== undefined || data.phone !== undefined, {
    message: "No se enviaron campos para actualizar (name o phone)",
    path: ["name"]
  })

// POST /auth/change-password -> { currentPassword, newPassword }
// La contraseña actual no se valida con passwordSchema porque los usuarios
// viejos pueden tener contraseñas que no cumplen las reglas nuevas
export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string("La contraseña actual es obligatoria")
      .min(1, "La contraseña actual es obligatoria")
      .max(72, "La contraseña actual no puede superar los 72 caracteres"),
    newPassword: passwordSchema
  })
  .refine((data) => data.newPassword !== data.currentPassword, {
    message: "La nueva contraseña debe ser distinta de la actual",
    path: ["newPassword"]
  })

// POST /auth/forgot-password -> { email }
export const forgotPasswordSchema = z.object({
  email: emailSchema
})

// POST /auth/reset-password -> { token, newPassword }
// El token que se manda por mail son 64 caracteres hex (32 bytes aleatorios)
export const resetPasswordSchema = z.object({
  token: z
    .string("El token es obligatorio")
    .trim()
    .min(32, "El token no es válido")
    .max(200, "El token no es válido"),
  newPassword: passwordSchema
})

export type RegisterUserInput = z.infer<typeof registerUserSchema>
export type LoginUserInput = z.infer<typeof loginUserSchema>
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>
