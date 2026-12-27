import { model, Model, Schema } from "mongoose"

// Contador genérico por nombre (ej: "order-2026"). Se usa para generar números
// legibles y únicos (ORD-2026-0001) sin contar documentos: el $inc sobre un
// único documento es atómico, así dos pedidos simultáneos nunca repiten número.
export interface ICounter {
  name: string
  seq: number
}

const CounterSchema = new Schema<ICounter>(
  {
    name: { type: String, required: true, trim: true },
    seq: { type: Number, required: true, default: 0, min: 0 }
  },
  {
    versionKey: false
  }
)

CounterSchema.index({ name: 1 }, { unique: true })

const Counter: Model<ICounter> = model("Counter", CounterSchema)

export default Counter
