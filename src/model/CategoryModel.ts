import { model, Model, Schema } from "mongoose"
import Icategory from "../interfaces/Icategory"

const CategorySchema = new Schema<Icategory>(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    slug: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 80 },
    description: { type: String, default: "", trim: true, maxlength: 500 },
    image: { type: String, default: "" },
    parent: { type: Schema.Types.ObjectId, ref: "Category", default: null },
    order: { type: Number, default: 0, min: 0 },
    active: { type: Boolean, default: true }
  },
  {
    timestamps: true,
    versionKey: false
  }
)

// Orden del listado público: primero las activas y por el orden configurado en el admin
CategorySchema.index({ active: 1, order: 1, name: 1 })

const Category: Model<Icategory> = model("Category", CategorySchema)

export default Category
