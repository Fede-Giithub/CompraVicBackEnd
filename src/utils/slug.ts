// Convierte un texto en un slug amigable para URLs:
// "Silla Gamer Ñandú" -> "silla-gamer-nandu"
export const slugify = (value: string): string => {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // quita tildes/acentos
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "")
}

// Regex de un slug válido: minúsculas, números y guiones simples
export const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// Genera un slug único: si "remera" ya existe prueba "remera-2", "remera-3", ...
export const generateUniqueSlug = async (
  baseValue: string,
  isTaken: (slug: string) => Promise<boolean>
): Promise<string> => {
  const base = slugify(baseValue) || "item"

  let candidate = base
  let suffix = 2

  while (await isTaken(candidate)) {
    candidate = `${base}-${suffix}`
    suffix += 1
  }

  return candidate
}
