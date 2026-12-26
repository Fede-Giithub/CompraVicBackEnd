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

export type RegisterUserInput = z.infer<typeof registerUserSchema>
export type LoginUserInput = z.infer<typeof loginUserSchema>
