import { createOpenAI } from "@ai-sdk/openai"
import env from "./env"

// La API key y el modelo se leen desde config/env (que ya cargó el .env)
const openrouter = createOpenAI({
  apiKey: env.OPENROUTER_API_KEY ?? "",
  baseURL: "https://openrouter.ai/api/v1"
})

export default openrouter
