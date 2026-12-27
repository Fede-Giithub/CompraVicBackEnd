// Plantillas HTML de los mails (contacto y recuperación de contraseña)

import { escapeHtml } from "../utils/escapeHtml"

const createTemplate = (emailUser: string, message: string) => {
  return `<html>
  <body style="font-family: Arial, sans-serif; padding: 20px; background: #f4f4f4;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; margin: auto; background: #ffffff; border-radius: 8px; overflow: hidden;">
      
      <tr>
        <td style="background: #111; padding: 20px; text-align: center; color: #ffffff;">
          <h2 style="margin: 0;">Tienda de software ${emailUser}</h2>
        </td>
      </tr>

      <tr>
        <td style="padding: 30px;">
          <h3 style="margin-top: 0; color: #333;">Nuevo mensaje</h3>
          <p style="font-size: 16px; line-height: 1.5; color: #555;">
            ${message}
          </p>

          <hr style="margin: 30px 0; border: none; border-top: 1px solid #eee;" />

          <p style="font-size: 14px; color: #999; text-align: center;">
            Este correo fue enviado automáticamente desde tu sitio web.
          </p>
        </td>
      </tr>

    </table>
  </body>
</html>
`
}

// Mail de recuperación de contraseña (Fase 3 / Etapa 3A).
// resetUrl sale de FRONTEND_URL + el token: se escapa igual por prolijidad.
export const createResetPasswordTemplate = (resetUrl: string, expiresInMinutes: number) => {
  const safeUrl = escapeHtml(resetUrl)

  return `<html>
  <body style="font-family: Arial, sans-serif; padding: 20px; background: #f4f4f4;">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; margin: auto; background: #ffffff; border-radius: 8px; overflow: hidden;">

      <tr>
        <td style="background: #111; padding: 20px; text-align: center; color: #ffffff;">
          <h2 style="margin: 0;">CompraVic</h2>
        </td>
      </tr>

      <tr>
        <td style="padding: 30px;">
          <h3 style="margin-top: 0; color: #333;">Restablecé tu contraseña</h3>
          <p style="font-size: 16px; line-height: 1.5; color: #555;">
            Recibimos un pedido para cambiar la contraseña de tu cuenta.
            Si fuiste vos, hacé clic en el siguiente botón:
          </p>

          <p style="text-align: center; margin: 30px 0;">
            <a href="${safeUrl}" style="background: #111; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-size: 16px;">
              Crear nueva contraseña
            </a>
          </p>

          <p style="font-size: 14px; line-height: 1.5; color: #555;">
            El enlace vence en ${expiresInMinutes} minutos y se puede usar una sola vez.
            Si no pediste este cambio, ignorá este correo: tu contraseña actual sigue funcionando.
          </p>

          <p style="font-size: 12px; line-height: 1.5; color: #999; word-break: break-all;">
            Si el botón no funciona, copiá y pegá este enlace en el navegador:<br />
            ${safeUrl}
          </p>

          <hr style="margin: 30px 0; border: none; border-top: 1px solid #eee;" />

          <p style="font-size: 14px; color: #999; text-align: center;">
            Este correo fue enviado automáticamente desde CompraVic.
          </p>
        </td>
      </tr>

    </table>
  </body>
</html>
`
}

export default createTemplate