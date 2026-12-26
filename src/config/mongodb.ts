import { connect } from "mongoose"
import env from "./env"

const connectDB = async (): Promise<void> => {
  try {
    await connect(env.URI_DB)
    console.log("✅ Conectado a Mongo DB con éxito!")
  } catch (e) {
    console.error("❌ Error al conectarse a Mongo DB:", (e as Error).message)
    process.exit(1)
  }
}

export default connectDB
