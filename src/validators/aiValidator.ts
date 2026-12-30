// Validación del asistente virtual con IA (Fase 4 / Etapa 4A)

import { z } from "zod"

// Id de sesión de chat: el backend genera un UUID cuando el cliente no lo manda.
// Se aceptan los mismos caracteres seguros que el sessionId del carrito
// (sirven en URL, headers y logs sin escaparse).
export const CHAT_SESSION_ID_REGEX = /^[A-Za-z0-9._:-]{8,80}$/
export const CHAT_SESSION_ID_MESSAGE =
  "El sessionId debe tener entre 8 y 80 caracteres (letras, números, . _ : -)"

// Tope del mensaje del usuario: protege los tokens del modelo y el tamaño del body
export const MAX_CHAT_MESSAGE_LENGTH = 1000

export const chatSessionIdSchema = z
  .string("El sessionId es obligatorio")
  .trim()
  .regex(CHAT_SESSION_ID_REGEX, CHAT_SESSION_ID_MESSAGE)

// POST /ai/chat -> { message, sessionId? }
export const chatRequestSchema = z.object({
  message: z
    .string("El mensaje es obligatorio")
    .trim()
    .min(1, "El mensaje no puede estar vacío")
    .max(
      MAX_CHAT_MESSAGE_LENGTH,
      `El mensaje no puede superar los ${MAX_CHAT_MESSAGE_LENGTH} caracteres`
    ),
  // Sin sessionId se crea una sesión nueva y su id viaja en la respuesta.
  // Un "" (el front que todavía no tiene sesión) se toma como "no enviado".
  sessionId: z
    .string("El sessionId debe ser un texto")
    .trim()
    .optional()
    .transform((value) => (value === "" ? undefined : value))
    .refine(
      (value) => value === undefined || CHAT_SESSION_ID_REGEX.test(value),
      CHAT_SESSION_ID_MESSAGE
    )
})

export type ChatRequestInput = z.infer<typeof chatRequestSchema>
