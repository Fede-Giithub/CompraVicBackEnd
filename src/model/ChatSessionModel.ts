import { model, Model, Schema } from "mongoose"
import IchatSession from "../interfaces/IchatSession"

const ChatSessionSchema = new Schema<IchatSession>(
  {
    // null = invitado: la conversación se identifica solo por sessionId
    user: { type: Schema.Types.ObjectId, ref: "User", default: null },
    sessionId: { type: String, required: true, trim: true, maxlength: 80 },
    // Opcional: el título sale del primer mensaje del usuario
    title: { type: String, trim: true, default: null, maxlength: 80 }
  },
  {
    timestamps: true,
    versionKey: false
  }
)

// Un solo documento por sessionId: es la clave con la que el cliente retoma el chat
ChatSessionSchema.index({ sessionId: 1 }, { unique: true })
// Sesiones de un usuario logueado, de la más reciente a la más vieja
ChatSessionSchema.index({ user: 1, updatedAt: -1 })

const ChatSession: Model<IchatSession> = model("ChatSession", ChatSessionSchema)

export default ChatSession
