// Sesión de chat con el asistente virtual (Fase 4 / Etapa 4A)
import { Types } from "mongoose"

interface IchatSession {
  // Usuario logueado dueño de la conversación; null si es un invitado
  user?: Types.ObjectId | null
  // Id público de la sesión: lo genera el backend (UUID) cuando el cliente no
  // lo manda, y es lo que el front usa para retomar la conversación
  sessionId: string
  // Título de la conversación (por ahora, el primer mensaje del usuario)
  title?: string | null
  createdAt?: Date
  updatedAt?: Date
}

export default IchatSession
