import { Request } from "express"

// Descarta los query params vacíos (?name=&stock=&page=) para que no ensucien
// la query ni rompan la validación de Zod
export const cleanQuery = (query: Request["query"]): Record<string, unknown> => {
  return Object.fromEntries(
    Object.entries(query).filter(([, value]) => !(typeof value === "string" && value.trim() === ""))
  )
}
