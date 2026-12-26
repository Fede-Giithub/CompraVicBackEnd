// Verificación end-to-end de la Etapa 1C: favoritos y reseñas.
//
// Levanta la app en un puerto libre, crea dos usuarios y un producto temporal,
// prueba los endpoints por HTTP y comprueba que ratingAverage / ratingCount se
// recalculen al crear, editar y eliminar reseñas. Al terminar borra todo lo que
// creó (usuarios, producto, categoría y reseñas), así se puede correr las veces
// que haga falta contra la base de desarrollo.
//
// Uso:
//   npm run verify:reviews

import { AddressInfo } from "node:net"
import mongoose, { Types } from "mongoose"
// OJO: config/env es el primer import para que el .env esté cargado
import env from "../config/env"
import app from "../app"
import Category from "../model/CategoryModel"
import Product from "../model/ProductModel"
import Review from "../model/ReviewModel"
import User from "../model/UserModel"

const SUFFIX = Date.now()
const PASSWORD = "verify1234"

interface ApiResult {
  status: number
  // El body varía según el endpoint: se inspecciona en cada verificación
  body: any
}

const assert = (condition: unknown, message: string): void => {
  if (!condition) {
    throw new Error(`❌ ${message}`)
  }

  console.log(`✅ ${message}`)
}

const main = async (): Promise<void> => {
  await mongoose.connect(env.URI_DB)

  const server = app.listen(0)
  await new Promise<void>((resolve) => server.once("listening", () => resolve()))

  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`

  const emailA = `verify-a-${SUFFIX}@test.com`
  const emailB = `verify-b-${SUFFIX}@test.com`

  let categoryId: Types.ObjectId | undefined
  let productId: Types.ObjectId | undefined

  const api = async (
    method: string,
    path: string,
    options: { token?: string; body?: unknown } = {}
  ): Promise<ApiResult> => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    })

    const text = await response.text()

    return { status: response.status, body: text ? JSON.parse(text) : null }
  }

  try {
    // ---- usuarios de prueba (por HTTP, como lo haría el front) ----
    for (const email of [emailA, emailB]) {
      const registered = await api("POST", "/auth/register", { body: { email, password: PASSWORD } })

      assert(registered.status === 201, `POST /auth/register (${email}) responde 201`)
    }

    const loginA = await api("POST", "/auth/login", { body: { email: emailA, password: PASSWORD } })
    const loginB = await api("POST", "/auth/login", { body: { email: emailB, password: PASSWORD } })

    assert(Boolean(loginA.body?.token && loginB.body?.token), "Login de los dos usuarios de prueba")

    const tokenA: string = loginA.body.token
    const tokenB: string = loginB.body.token

    // ---- categoría y producto temporales ----
    const category = await Category.create({ name: `Verify ${SUFFIX}`, slug: `verify-${SUFFIX}` })

    categoryId = category._id

    const product = await Product.create({
      name: `Producto Verify ${SUFFIX}`,
      slug: `producto-verify-${SUFFIX}`,
      description: "Producto temporal para verificar reseñas y favoritos",
      stock: 5,
      category: category._id,
      price: 1000
    })

    productId = product._id

    const productPath = `/products/${String(productId)}`

    const ratingOf = async (): Promise<{ ratingAverage: number; ratingCount: number }> => {
      const { body } = await api("GET", productPath)

      return { ratingAverage: body.data.ratingAverage, ratingCount: body.data.ratingCount }
    }

    // ---- reseñas ----
    let rating = await ratingOf()

    assert(
      rating.ratingAverage === 0 && rating.ratingCount === 0,
      "Producto sin reseñas: ratingAverage 0 y ratingCount 0"
    )

    // 5 estrellas del usuario A
    let res = await api("POST", `${productPath}/reviews`, {
      token: tokenA,
      body: { rating: 5, comment: "Excelente" }
    })

    assert(res.status === 201, `POST /products/:id/reviews responde 201 (dio ${res.status})`)

    const reviewA: string = res.body.data._id

    // 4 estrellas del usuario B (sin comentario)
    res = await api("POST", `${productPath}/reviews`, { token: tokenB, body: { rating: 4 } })

    assert(res.status === 201, "Segunda reseña creada (rating 4)")

    const reviewB: string = res.body.data._id

    rating = await ratingOf()

    assert(rating.ratingAverage === 4.5, `Promedio (5 + 4) / 2 = 4.5 (dio ${rating.ratingAverage})`)
    assert(rating.ratingCount === 2, `ratingCount = 2 (dio ${rating.ratingCount})`)

    // Una sola reseña por usuario y producto
    res = await api("POST", `${productPath}/reviews`, { token: tokenA, body: { rating: 1 } })

    assert(res.status === 409, `Reseña duplicada del mismo usuario responde 409 (dio ${res.status})`)

    // Listado público paginado
    res = await api("GET", `${productPath}/reviews?page=1&limit=1`)

    assert(
      res.status === 200 && res.body.data.length === 1 && res.body.meta.total === 2 && res.body.meta.pages === 2,
      "GET /products/:id/reviews pagina de a 1 con total 2 y 2 páginas"
    )
    assert(!JSON.stringify(res.body).includes("@test.com"), "El listado público no expone el email del autor")

    // Editar: el promedio se recalcula (5 + 2) / 2 = 3.5
    res = await api("PATCH", `/reviews/${reviewB}`, { token: tokenB, body: { rating: 2 } })

    assert(res.status === 200, `PATCH /reviews/:id del autor responde 200 (dio ${res.status})`)

    rating = await ratingOf()

    assert(rating.ratingAverage === 3.5, `Promedio tras editar a 2: 3.5 (dio ${rating.ratingAverage})`)

    // Otro usuario no puede borrar la reseña
    res = await api("DELETE", `/reviews/${reviewA}`, { token: tokenB })

    assert(res.status === 403, `DELETE de una reseña ajena responde 403 (dio ${res.status})`)

    // Borrar la reseña de 5 -> queda solo la de 2
    res = await api("DELETE", `/reviews/${reviewA}`, { token: tokenA })

    assert(res.status === 200, `DELETE /reviews/:id del autor responde 200 (dio ${res.status})`)

    rating = await ratingOf()

    assert(rating.ratingAverage === 2, `Promedio tras borrar la de 5: 2 (dio ${rating.ratingAverage})`)
    assert(rating.ratingCount === 1, `ratingCount = 1 (dio ${rating.ratingCount})`)

    // Borrar la última -> el promedio vuelve a 0
    res = await api("DELETE", `/reviews/${reviewB}`, { token: tokenB })

    assert(res.status === 200, "Se borra la última reseña")

    rating = await ratingOf()

    assert(
      rating.ratingAverage === 0 && rating.ratingCount === 0,
      "Sin reseñas: ratingAverage y ratingCount vuelven a 0"
    )

    // ---- favoritos ----
    res = await api("GET", "/users/me/favorites")

    assert(res.status === 401, `GET /users/me/favorites sin token responde 401 (dio ${res.status})`)

    res = await api("POST", `/users/me/favorites/${String(productId)}`, { token: tokenA })

    assert(
      res.status === 200 && res.body.data.favorite === true && res.body.data.favoritesCount === 1,
      "POST /users/me/favorites/:productId agrega el favorito"
    )

    res = await api("GET", "/users/me/favorites", { token: tokenA })

    assert(
      res.status === 200 &&
        res.body.data.length === 1 &&
        res.body.data[0]._id === String(productId) &&
        res.body.data[0].category?.slug === `verify-${SUFFIX}`,
      "GET /users/me/favorites devuelve el producto populado con su categoría"
    )

    // El mismo POST hace toggle: ahora lo quita
    res = await api("POST", `/users/me/favorites/${String(productId)}`, { token: tokenA })

    assert(
      res.body.data.favorite === false && res.body.data.favoritesCount === 0,
      "El segundo POST quita el favorito (toggle)"
    )

    res = await api("GET", "/users/me/favorites", { token: tokenA })

    assert(res.body.data.length === 0, "Sin favoritos la lista queda vacía")

    // Un producto inactivo no aparece en favoritos
    await api("POST", `/users/me/favorites/${String(productId)}`, { token: tokenA })
    await Product.updateOne({ _id: productId }, { active: false })

    res = await api("GET", "/users/me/favorites", { token: tokenA })

    assert(res.body.data.length === 0, "Un producto inactivo no aparece en los favoritos")

    await Product.updateOne({ _id: productId }, { active: true })

    // Producto inexistente -> 404
    res = await api("POST", `/users/me/favorites/${String(new Types.ObjectId())}`, { token: tokenA })

    assert(res.status === 404, `Favorito de un producto inexistente responde 404 (dio ${res.status})`)

    console.log("\n🎉 Etapa 1C verificada: reseñas y favoritos OK")
  } finally {
    // ---- limpieza: se borra todo lo que creó el script ----
    if (productId) {
      await Review.deleteMany({ product: productId })
      await Product.deleteOne({ _id: productId })
    }

    if (categoryId) {
      await Category.deleteOne({ _id: categoryId })
    }

    await User.deleteMany({ email: { $in: [emailA, emailB] } })

    server.close()
    await mongoose.disconnect()
  }
}

main().catch((error) => {
  console.error("\n💥 Falló la verificación:", error instanceof Error ? error.message : error)
  process.exit(1)
})

