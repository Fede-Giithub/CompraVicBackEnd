// Valor histórico que se guardaba en Product.image cuando el producto no tenía
// imagen. Se mantiene para que la migración a `images[]` lo ignore.
export const NO_IMAGE_FILENAME = "No contiene imagen"

// Máximo de imágenes por producto (también es el límite de archivos por request en multer)
export const MAX_PRODUCT_IMAGES = 6
