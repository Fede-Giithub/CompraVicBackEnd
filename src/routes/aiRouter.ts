// Asistente virtual con IA (Fase 4 / Etapa 4A)
// Se monta en /ai
//
// POST   http://localhost:3000/ai/chat             body: { message, sessionId? }
// GET    http://localhost:3000/ai/chat/:sessionId  historial de la sesión
// DELETE http://localhost:3000/ai/chat/:sessionId  borra la sesión (reiniciar chat)
//
// El token no es obligatorio: si viene, la sesión se asocia al usuario logueado.
// Los invitados se identifican con el sessionId que devuelve POST /ai/chat.

import { Router } from "express"
import AIController from "../controllers/aiController"
import { aiChatSessionLimiter, aiLimiter } from "../middleware/rateLimitMiddleware"
import { optionalUserMiddleware } from "../middleware/userMiddleware"

export const airouter = Router()

// Límite por IP configurable por env: AI_RATE_LIMIT_MAX / AI_RATE_LIMIT_WINDOW_MINUTES.
// Además del límite por IP, POST /ai/chat tiene uno por sesión + IP para cuidar
// los tokens (ver aiChatSessionLimiter).
airouter.post("/chat", aiLimiter, optionalUserMiddleware, aiChatSessionLimiter, AIController.chat)

// Historial y borrado: solo leen/escriben la base, no gastan tokens
airouter.get("/chat/:sessionId", optionalUserMiddleware, AIController.getHistory)
airouter.delete("/chat/:sessionId", optionalUserMiddleware, AIController.deleteSession)

export default airouter
