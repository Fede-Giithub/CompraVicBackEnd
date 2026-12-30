// Asistente virtual con IA (Fase 4 / Etapa 4A + Etapa 4B): chat con historial
// persistente y tool calling sobre el catálogo, los pedidos y el carrito.
//
// POST   /ai/chat             -> { message, sessionId? } -> { reply, sessionId, referencedProducts }
// GET    /ai/chat/:sessionId  -> historial de la conversación
// DELETE /ai/chat/:sessionId  -> borra la sesión y sus mensajes
//
// La conversación se guarda turno por turno en MongoDB (ChatSession +
// ChatMessage). El modelo recibe los últimos mensajes de la sesión como
// contexto, así recuerda lo que se habló antes dentro del mismo chat.
// Si el request trae token, el asistente además puede consultar los pedidos y
// el carrito de ese usuario (herramientas getMyOrders / getMyCart).

import { NextFunction, Request, Response } from "express"
import env from "../config/env"
import AppError from "../errors/AppError"
import ChatMessage from "../model/ChatMessageModel"
import { AiProductReference } from "../services/aiToolsService"
import {
  buildSessionTitle,
  deleteChatSession,
  generateAssistantReply,
  getChatHistory,
  getContextMessages,
  getOrCreateChatSession,
  touchChatSession
} from "../services/chatService"
import {
  CHAT_SESSION_ID_MESSAGE,
  chatRequestSchema,
  chatSessionIdSchema
} from "../validators/aiValidator"

// El sessionId llega por la URL: si el formato no es válido se responde 400 con
// el motivo (el ZodError de un schema suelto no trae detalle por campo y el
// errorMiddleware lo devolvería vacío)
const parseSessionId = (raw: unknown): string => {
  const parsed = chatSessionIdSchema.safeParse(raw)

  if (!parsed.success) {
    throw AppError.badRequest(CHAT_SESSION_ID_MESSAGE)
  }

  return parsed.data
}

class AIController {
  // POST http://localhost:3000/ai/chat  body: { message, sessionId? }
  // Sin sessionId se abre una sesión nueva; en ambos casos se devuelve el
  // sessionId para que el front lo guarde y siga la conversación.
  static chat = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      if (!env.aiConfigured) {
        throw AppError.unavailable("El asistente virtual no está configurado")
      }

      const { message, sessionId: requestedSessionId } = chatRequestSchema.parse(req.body ?? {})

      const session = await getOrCreateChatSession({
        sessionId: requestedSessionId,
        userId: req.user?.id,
        title: buildSessionTitle(message)
      })

      // 1) Se guarda lo que escribió el usuario
      const userMessage = await ChatMessage.create({
        session: session._id,
        role: "user",
        content: message
      })

      let reply: string
      let referencedProducts: AiProductReference[]

      try {
        // 2) Contexto: los últimos 10 mensajes previos de la misma sesión
        const history = await getContextMessages(session._id, userMessage._id)

        // 3) Respuesta del modelo. Si hay usuario autenticado, el asistente
        // puede consultar sus pedidos y su carrito (herramientas de cuenta)
        const assistantReply = await generateAssistantReply({
          message,
          history,
          userId: req.user?.id ?? null
        })

        reply = assistantReply.reply
        referencedProducts = assistantReply.referencedProducts
      } catch (error) {
        // Si la API externa falló se deshace el turno del usuario: el historial
        // no queda con un mensaje colgado sin respuesta y el reintento no
        // duplica el mensaje
        await ChatMessage.deleteOne({ _id: userMessage._id })

        throw error
      }

      // 4) Se guarda la respuesta para que esté disponible como contexto
      const assistantMessage = await ChatMessage.create({
        session: session._id,
        role: "assistant",
        content: reply
      })

      await touchChatSession(session._id)

      res.json({
        success: true,
        reply,
        sessionId: session.sessionId,
        messageId: String(assistantMessage._id),
        // Productos que mencionó el asistente (de las herramientas): el front
        // los usa para mostrar las tarjetas de producto
        referencedProducts
      })
    } catch (error) {
      next(error)
    }
  }

  // GET http://localhost:3000/ai/chat/:sessionId
  // Historial completo de la sesión, del mensaje más viejo al más nuevo
  static getHistory = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const sessionId = parseSessionId(req.params.sessionId)
      const data = await getChatHistory(sessionId)

      res.json({
        success: true,
        data
      })
    } catch (error) {
      next(error)
    }
  }

  // DELETE http://localhost:3000/ai/chat/:sessionId
  // Borra la sesión y todos sus mensajes: el chat arranca de cero
  static deleteSession = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void | Response> => {
    try {
      const sessionId = parseSessionId(req.params.sessionId)
      const { deletedMessages } = await deleteChatSession(sessionId)

      res.json({
        success: true,
        message: "Sesión de chat eliminada correctamente",
        data: { sessionId, deletedMessages }
      })
    } catch (error) {
      next(error)
    }
  }
}

export default AIController
