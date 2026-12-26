// Nombre público del autor de una reseña: se usa solo la parte local del email
// ("federico@gmail.com" -> "federico"). El email completo nunca se expone en un
// endpoint público.
export const publicAuthorName = (email?: string | null): string => {
  const [local] = (email ?? "").split("@")
  const name = local?.trim()

  return name ? name : "Usuario"
}
