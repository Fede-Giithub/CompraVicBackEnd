import nodemailer from "nodemailer"
import env from "./env"

// Las credenciales se leen desde config/env (que ya cargó y validó el .env)
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: env.EMAIL_USER,
    pass: env.EMAIL_PASS
  }
})

export default transporter
