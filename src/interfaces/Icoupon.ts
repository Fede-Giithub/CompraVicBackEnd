// Cupón de descuento (Fase 3 / Etapa 3B)
export type CouponType = "percent" | "fixed"

interface Icoupon {
  // Código con el que se aplica el cupón (siempre en mayúsculas)
  code: string
  // percent = porcentaje del subtotal; fixed = monto fijo
  type: CouponType
  // Porcentaje (hasta 100) o monto fijo (mayor a 0)
  value: number
  // Compra mínima (subtotal) para poder usarlo; 0 = sin mínimo
  minPurchase: number
  // Tope de usos; null = ilimitado
  maxUses?: number | null
  // Veces que ya se usó: lo incrementa el checkout de forma atómica
  usedCount: number
  validFrom: Date
  validTo: Date
  active: boolean
  createdAt?: Date
  updatedAt?: Date
}

export default Icoupon
