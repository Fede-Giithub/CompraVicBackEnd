import { model, Model, Schema } from "mongoose"
import Iproduct, { IProductImage } from "../interfaces/Iproduct"
import { computeDiscountPercent } from "../utils/pricing"

// Cada imagen tiene su url (archivo en /uploads o URL externa), texto alternativo y orden
const ProductImageSchema = new Schema<IProductImage>(
  {
    url: { type: String, required: true, trim: true, maxlength: 300 },
    alt: { type: String, default: "", trim: true, maxlength: 160 },
    order: { type: Number, default: 0, min: 0 }
  },
  { _id: false }
)

const ProductSchema = new Schema<Iproduct>(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, trim: true, lowercase: true },
    // El SKU es opcional: dos productos sin SKU no chocan porque el índice es parcial
    sku: { type: String, trim: true, default: undefined },
    description: { type: String, default: "No tiene descripción" },
    stock: { type: Number, default: 0, min: 0 },
    category: { type: Schema.Types.ObjectId, ref: "Category", required: true },
    price: { type: Number, default: 0, min: 0 },
    discountPrice: { type: Number, min: 0, default: null },
    discountPercent: { type: Number, min: 0, max: 100, default: 0 },
    images: { type: [ProductImageSchema], default: [] },
    tags: { type: [String], default: [] },
    featured: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
    deletedAt: { type: Date, default: null },
    // Reseñas (Etapa 1C): los recalcula reviewService en cada alta/edición/baja
    ratingAverage: { type: Number, min: 0, max: 5, default: 0 },
    ratingCount: { type: Number, min: 0, default: 0 }
  },
  {
    timestamps: true,
    versionKey: false
  }
)

// Índices parciales: solo aplican cuando el campo es realmente un string, así los
// documentos viejos (sin slug/sku) no rompen la creación de índices en la migración
ProductSchema.index({ slug: 1 }, { unique: true, partialFilterExpression: { slug: { $type: "string" } } })
ProductSchema.index({ sku: 1 }, { unique: true, partialFilterExpression: { sku: { $type: "string" } } })
ProductSchema.index({ deletedAt: 1, active: 1, category: 1 })
ProductSchema.index({ featured: -1, createdAt: -1 })

// Búsqueda de texto libre (GET /products?q=): Mongo permite un solo índice text por
// colección. Los pesos hacen que un match en el nombre valga más que en la descripción.
// OJO: $text busca palabras completas (con stemming en español), no prefijos.
ProductSchema.index(
  { name: "text", description: "text", tags: "text" },
  {
    name: "product_text_search",
    weights: { name: 10, tags: 5, description: 1 },
    default_language: "spanish"
  }
)

// Apoyo a los filtros y órdenes del catálogo público (Etapa 1B)
ProductSchema.index({ deletedAt: 1, active: 1, createdAt: -1 })
ProductSchema.index({ deletedAt: 1, active: 1, price: 1 })
ProductSchema.index({ deletedAt: 1, active: 1, tags: 1 })

// discountPercent siempre se calcula a partir de price y discountPrice
ProductSchema.pre("validate", function (next) {
  if (this.discountPrice !== undefined && this.discountPrice !== null) {
    if (this.discountPrice >= this.price) {
      this.invalidate("discountPrice", "El precio de oferta debe ser menor que el precio")
      return next()
    }
  }

  this.discountPercent = computeDiscountPercent(this.price, this.discountPrice)

  next()
})

const Product: Model<Iproduct> = model("Product", ProductSchema)

export default Product