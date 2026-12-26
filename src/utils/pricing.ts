// Porcentaje de descuento (0 a 100) derivado del precio de lista y el de oferta.
// Si no hay precio de oferta (o no es menor al precio) el descuento es 0.
export const computeDiscountPercent = (price: number, discountPrice?: number | null): number => {
  if (discountPrice === undefined || discountPrice === null) return 0
  if (price <= 0 || discountPrice >= price) return 0
  if (discountPrice <= 0) return 100
  return Math.round((1 - discountPrice / price) * 100)
}
