import { NextFunction, Request, Response } from "express"
import { z } from "zod"
import env from "../config/env"
import transporter from "../config/emailConfig"
import AppError from "../errors/AppError"
import createTemplate, { createResetPasswordTemplate } from "../templates/emailTemplate"
import { escapeHtml, sanitizeHeader } from "../utils/escapeHtml"

const contactSchema = z.object({
  subject: z
    .string("El asunto es obligatorio")
    .trim()
    .min(2, "El asunto es demasiado corto")
    .max(120, "El asunto es demasiado largo"),
  email: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() : value),
    z.email("El email no es válido").max(120, "El email es demasiado largo")
  ),
  message: z
    .string("El mensaje es obligatorio")
    .trim()
    .min(5, "El mensaje es demasiado corto")
    .max(2000, "El mensaje es demasiado largo")
})

// POST http://localhost:3000/email/send
// body: { "subject": "...", "email": "usuario@mail.com", "message": "..." }
const emailService = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!env.emailConfigured) {
      throw AppError.unavailable("El servicio de correo no está configurado")
    }

    const { subject, email: emailUser, message } = contactSchema.parse(req.body ?? {})

    await transporter.sendMail({
      // El remitente debe ser la casilla configurada: Gmail rechaza que se
      // envíe "desde" el mail del usuario (spoofing). Su mail va en replyTo.
      from: env.EMAIL_USER,
      to: env.EMAIL_USER,
      replyTo: emailUser,
      subject: sanitizeHeader(subject),
      html: createTemplate(emailUser, escapeHtml(message))
    })

    res.json({ success: true, message: "Mensaje enviado correctamente." })
  } catch (error) {
    next(error)
  }
}

// Mail de recuperación de contraseña (Fase 3 / Etapa 3A).
// Lo usa POST /auth/forgot-password con el enlace al frontend (FRONTEND_URL).
// El que llama debe verificar antes que env.emailConfigured sea true.
export const sendPasswordResetEmail = async (
  to: string,
  resetUrl: string,
  expiresInMinutes: number
): Promise<void> => {
  await transporter.sendMail({
    from: env.EMAIL_USER,
    to,
    subject: sanitizeHeader("Restablecé tu contraseña - CompraVic"),
    html: createResetPasswordTemplate(resetUrl, expiresInMinutes)
  })
}

export default emailService
