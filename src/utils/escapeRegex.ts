// Escapa caracteres especiales de regex para evitar inyección de regex
// y ReDoS cuando se buscan textos que vienen del usuario.
export const escapeRegex = (value: string): string => {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
