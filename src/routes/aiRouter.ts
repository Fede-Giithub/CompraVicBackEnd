import { Router } from "express"
import { generateText } from "ai"
import { z } from "zod"
import env from "../config/env"
import openrouter from "../config/configai"
import AppError from "../errors/AppError"
import { aiLimiter } from "../middleware/rateLimitMiddleware"
import Product from "../model/ProductModel"

export const airouter = Router()

const chatSchema = z.object({
  message: z
    .string("El mensaje es obligatorio")
    .trim()
    .min(1, "El mensaje no puede estar vacío")
    .max(1000, "El mensaje no puede superar los 1000 caracteres")
})

// Límite configurable por env: AI_RATE_LIMIT_MAX / AI_RATE_LIMIT_WINDOW_MINUTES
airouter.use(aiLimiter)

airouter.post("/chat", async (req, res, next) => {
  try {
    if (!env.aiConfigured) {
      throw AppError.unavailable("El asistente virtual no está configurado")
    }

    const { message } = chatSchema.parse(req.body ?? {})

    // Traemos los productos de la DB (solo los que tienen stock y no están
    // eliminados: el asistente no debe ofrecer productos agotados)
    const productos = await Product.find({ stock: { $gt: 0 }, deletedAt: null, active: true })
      .select("name description price discountPrice stock category tags")
      .populate("category", "name slug")
      .lean()

    const { text } = await generateText({
      model: openrouter(env.OPENROUTER_MODEL),
      system: `Sos el asistente virtual de CompraVic, una tienda online.
Respondé siempre en español y de forma amable y concisa.
Solo respondé preguntas relacionadas a la tienda y sus productos.
Si te preguntan algo que no tiene que ver con la tienda, redirigí la conversación.

Estos son los productos disponibles actualmente:
${JSON.stringify(productos, null, 2)}`,
      prompt: message
    })

    return res.json({
      success: true,
      reply: text
    })
  } catch (error) {
    next(error)
  }
})
