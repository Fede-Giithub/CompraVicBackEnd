// Los mails se arman con HTML: todo dato que venga del usuario debe escaparse
// para evitar inyección de HTML/scripts en el correo.
export const escapeHtml = (value: string): string => {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

// Elimina saltos de línea para evitar inyección de headers (CRLF) en subject/from/to
export const sanitizeHeader = (value: string): string => {
  return value.replace(/[\r\n]+/g, " ").trim()
}
