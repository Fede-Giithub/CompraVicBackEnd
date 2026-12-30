import { model, Model, Schema } from "mongoose"
import IchatMessage from "../interfaces/IchatMessage"

const ChatMessageSchema = new Schema<IchatMessage>(
  {
    session: { type: Schema.Types.ObjectId, ref: "ChatSession", required: true },
    role: { type: String, enum: ["user", "assistant", "tool"], required: true },
    // Las respuestas del modelo pueden ser bastante más largas que el mensaje
    // del usuario (que está limitado a 1000 caracteres en el validador)
    content: { type: String, required: true, trim: true, maxlength: 8000 }
  },
  {
    timestamps: true,
    versionKey: false
  }
)

// Contexto de una sesión: los últimos N mensajes en orden cronológico
ChatMessageSchema.index({ session: 1, createdAt: 1 })

const ChatMessage: Model<IchatMessage> = model("ChatMessage", ChatMessageSchema)

export default ChatMessage
