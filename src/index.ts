// LEVANTAR NUESTRO SERVICIO: carga de entorno -> conexión a Mongo -> listen
// env tiene que ser el primer import: carga y valida el .env antes que el resto
import env from "./config/env"
import app from "./app"
import connectDB from "./config/mongodb"

const start = async (): Promise<void> => {
  try {
    // Primero la base: si Mongo no responde, no tiene sentido abrir el puerto
    await connectDB()

    app.listen(env.PORT, () => {
      console.log(`✅ Servidor en escucha en el puerto http://localhost:${env.PORT}`)
    })
  } catch (error) {
    console.error("❌ No se pudo iniciar el servidor:", (error as Error).message)
    process.exit(1)
  }
}

start()
