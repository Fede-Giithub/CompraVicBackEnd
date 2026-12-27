// Migración de los índices de pedidos (Fase 3 / Etapa 3B)
//
// La versión anterior del pedido guardaba un `orderNumber` con índice único. El
// modelo actual ya no usa ese campo, pero el índice quedó en la base: como Mongo
// indexa el campo que falta como null, ese índice único permite crear un solo
// pedido y el segundo falla con E11000 (el errorMiddleware lo devuelve como 409).
// Lo mismo pasa con cualquier índice viejo que el schema ya no declara.
//
// Este script alinea la colección con el modelo: borra los índices que el schema
// ya no declara y crea los que falten. Es idempotente.
//
// Uso:
//   npm run migrate:order-indexes              -> aplica los cambios
//   npm run migrate:order-indexes -- --dry-run -> solo informa, no escribe nada

import mongoose from "mongoose"
import env from "../config/env"
import Order from "../model/OrderModel"

const DRY_RUN = process.argv.includes("--dry-run")

// Firma de un índice independiente del orden de los campos: { user: 1, createdAt: -1 }
const signature = (fields: Record<string, unknown>): string =>
  Object.keys(fields)
    .sort()
    .map((field) => `${field}:${String(fields[field])}`)
    .join(",")

const run = async (): Promise<void> => {
  console.log(`🚀 Índices de la colección orders${DRY_RUN ? " (dry-run, no escribe)" : ""}`)

  await mongoose.connect(env.URI_DB)

  try {
    // Índices que declara el modelo hoy (el _id_ lo maneja Mongo, no se toca)
    const declared = new Set(Order.schema.indexes().map(([fields]) => signature(fields)))
    const existing = await Order.collection.indexes()
    const stale = existing.filter(
      (index) => index.name !== "_id_" && !declared.has(signature(index.key))
    )

    if (stale.length === 0) {
      console.log("   ✅ No hay índices viejos para borrar")
    }

    for (const index of stale) {
      if (DRY_RUN) {
        console.log(`   ⏭️  se borraría ${index.name} (${signature(index.key)})`)
        continue
      }

      await Order.collection.dropIndex(index.name as string)
      console.log(`   🗑️  índice viejo borrado: ${index.name} (${signature(index.key)})`)
    }

    if (!DRY_RUN) {
      await Order.createIndexes()
      console.log("   ✅ Índices alineados con el modelo (user, status, couponCode)")
    }

    console.log("\n🎉 Migración de índices finalizada")
  } finally {
    await mongoose.disconnect()
  }
}

run().catch(async (error) => {
  console.error("❌ Error en la migración de índices:", error)
  await mongoose.disconnect().catch(() => undefined)
  process.exit(1)
})
