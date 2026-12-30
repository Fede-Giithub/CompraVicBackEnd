// Mensaje de una sesión de chat (Fase 4 / Etapa 4A)
import { Types } from "mongoose"

// user = lo que escribe la persona; assistant = lo que responde el modelo;
// tool = resultado de una herramienta (reservado para etapas futuras)
export type ChatRole = "user" | "assistant" | "tool"

interface IchatMessage {
  // Sesión a la que pertenece el mensaje
  session: Types.ObjectId
  role: ChatRole
  content: string
  createdAt?: Date
  updatedAt?: Date
}

export default IchatMessage
