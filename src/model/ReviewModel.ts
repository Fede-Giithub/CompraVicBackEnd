import { model, Model, Schema } from "mongoose"
import Ireview from "../interfaces/Ireview"

const ReviewSchema = new Schema<Ireview>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    product: { type: Schema.Types.ObjectId, ref: "Product", required: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, default: "", trim: true, maxlength: 500 },
    // Las reseñas se publican aprobadas: el campo queda para una futura moderación
    approved: { type: Boolean, default: true }
  },
  {
    timestamps: true,
    versionKey: false
  }
)

// Una sola reseña por usuario y producto (lo garantiza también el índice único)
ReviewSchema.index({ user: 1, product: 1 }, { unique: true })
// Listado público paginado de las reseñas de un producto (más nuevas primero)
ReviewSchema.index({ product: 1, approved: 1, createdAt: -1 })

const Review: Model<Ireview> = model("Review", ReviewSchema)

export default Review
