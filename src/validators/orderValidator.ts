import { z } from "zod"
import { limitField, numberField, pageField } from "../utils/zodFields"

// ---- Pedidos (Fase 3 / Etapa 3B: integración con cupones) ----

const MAX_ORDER_ITEMS = 50
const MAX_ITEM_QUANTITY = 999

const orderProductSchema = z.object({
  productId: z
    .string("El id del producto es obligatorio")
    .trim()
    .regex(/^[a-f\d]{24}$/i, "El id del producto no es válido"),
  quantity: numberField(
    z
      .number("La cantidad es obligatoria")
      .int("La cantidad debe ser un número entero")
      .min(1, "La cantidad debe ser al menos 1")
      .max(MAX_ITEM_QUANTITY, `La cantidad no puede superar ${MAX_ITEM_QUANTITY}`)
  )
})

// POST /orders -> { products: [{ productId, quantity }], couponCode? }
// Es el mismo body que ya manda el carrito del frontend
export const createOrderSchema = z.object({
  products: z
    .array(orderProductSchema, "Los productos deben ser una lista")
    .min(1, "El pedido debe incluir al menos un producto")
    .max(MAX_ORDER_ITEMS, `Un pedido no puede tener más de ${MAX_ORDER_ITEMS} productos`),
  // "" se interpreta como "sin cupón"
  couponCode: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z
      .string("El código de cupón debe ser texto")
      .trim()
      .max(40, "El código de cupón no puede superar los 40 caracteres")
      .optional()
  )
})

// GET /orders/my?page=&limit=
export const myOrdersQuerySchema = z.object({
  page: pageField,
  limit: limitField
})

export type CreateOrderInput = z.infer<typeof createOrderSchema>
export type MyOrdersQuery = z.infer<typeof myOrdersQuerySchema>
