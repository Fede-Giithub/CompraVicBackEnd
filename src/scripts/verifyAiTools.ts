// Verificación de la Fase 4 / Etapa 4B: herramientas (tool calling) del
// asistente virtual contra MongoDB.
//
// Igual que verifyAiChat, acá NO se llama a OpenRouter: se ejecutan directamente
// las funciones de aiToolsService que usan las herramientas y se revisa el set
// que arma createAssistantTools. Así la prueba es repetible y no gasta tokens.
//
// Qué se verifica:
// - searchProducts: solo productos activos y sin soft delete; por defecto solo
//   con stock; filtros de texto (nombre/tags/descripción), categoría (slug,
//   nombre o id) y precio máximo (contra el precio final, con oferta); tope de
//   TOOL_SEARCH_PRODUCTS_LIMIT resultados; categoría inexistente -> lista vacía;
// - getProductDetail: por slug y por id, con descripción, stock y precio; null
//   para productos inactivos, eliminados o inexistentes;
// - getMyOrders: solo los pedidos del usuario, del más nuevo al más viejo, con
//   el tope TOOL_MY_ORDERS_LIMIT, estado, total y último cambio de estado;
// - getMyCart: ítems con precio actual y advertencias (mismo cálculo que
//   GET /cart); carrito inexistente -> resumen vacío;
// - createAssistantTools: getMyOrders y getMyCart solo existen con usuario
//   autenticado, y los productos que devuelven las herramientas se avisan por
//   onProductsReferenced (solo con los campos de AiProductReference).
//
// Uso:
//   npm run verify:ai-tools

import mongoose, { Types } from "mongoose"
// OJO: config/env es el primer import para que el .env esté cargado
import env from "../config/env"
import Iproduct from "../interfaces/Iproduct"
import Cart from "../model/CartModel"
import Category from "../model/CategoryModel"
import Order from "../model/OrderModel"
import Product from "../model/ProductModel"
import User from "../model/UserModel"
import {
  AiCartSummary,
  AiOrderSummary,
  AiProductDetail,
  AiProductReference,
  createAssistantTools,
  getMyCartForAssistant,
  getMyOrdersForAssistant,
  getProductDetailForAssistant,
  searchProductsForAssistant,
  TOOL_MY_ORDERS_LIMIT,
  TOOL_SEARCH_PRODUCTS_LIMIT
} from "../services/aiToolsService"

const assert = (condition: unknown, message: string): void => {
  if (!condition) {
    throw new Error(`❌ ${message}`)
  }

  console.log(`✅ ${message}`)
}

const main = async (): Promise<void> => {
  await mongoose.connect(env.URI_DB)

  // Sufijo único para que los datos de la prueba no choquen con los reales
  const SUFFIX = `${Date.now()}`

  // Todo lo que crea el script se anota acá para borrarlo al final
  const categoryIds: Types.ObjectId[] = []
  const productIds: Types.ObjectId[] = []
  const userIds: Types.ObjectId[] = []
  const orderNumbers: string[] = []

  try {
    // ---- datos de la prueba ----
    const category = await Category.create({
      name: `AI Verify ${SUFFIX}`,
      slug: `ai-verify-${SUFFIX}`
    })

    categoryIds.push(category._id)

    // Categoría con muchos productos para verificar el tope de la búsqueda
    const bulkCategory = await Category.create({
      name: `AI Verify Bulk ${SUFFIX}`,
      slug: `ai-verify-bulk-${SUFFIX}`
    })

    categoryIds.push(bulkCategory._id)

    // La palabra SUFFIX está solo en el nombre de estos productos: buscar por
    // ella deja afuera cualquier producto real de la base
    const productA = await Product.create({
      name: `Notebook AI ${SUFFIX}`,
      slug: `notebook-ai-${SUFFIX}`,
      description: `Notebook para pruebas de IA ${SUFFIX}`,
      stock: 5,
      category: category._id,
      price: 1000,
      discountPrice: 800,
      tags: ["gamer"]
    })

    const productOutOfStock = await Product.create({
      name: `Notebook AI Agotada ${SUFFIX}`,
      slug: `notebook-ai-agotada-${SUFFIX}`,
      stock: 0,
      category: category._id,
      price: 500
    })

    const productInactive = await Product.create({
      name: `Notebook AI Inactiva ${SUFFIX}`,
      slug: `notebook-ai-inactiva-${SUFFIX}`,
      stock: 3,
      category: category._id,
      price: 500,
      active: false
    })

    const productDeleted = await Product.create({
      name: `Notebook AI Borrada ${SUFFIX}`,
      slug: `notebook-ai-borrada-${SUFFIX}`,
      stock: 3,
      category: category._id,
      price: 500,
      deletedAt: new Date()
    })

    const productPremium = await Product.create({
      name: `Notebook AI Premium ${SUFFIX}`,
      slug: `notebook-ai-premium-${SUFFIX}`,
      stock: 2,
      category: category._id,
      price: 3000
    })

    const fillerProducts: Iproduct[] = Array.from(
      { length: TOOL_SEARCH_PRODUCTS_LIMIT + 1 },
      (_, index) =>
        ({
          name: `Producto Relleno ${index + 1}`,
          slug: `relleno-${index + 1}-${SUFFIX}`,
          stock: 4,
          category: bulkCategory._id,
          price: 100
        }) as Iproduct
    )

    const fillers = await Product.insertMany(fillerProducts)

    productIds.push(
      productA._id,
      productOutOfStock._id,
      productInactive._id,
      productDeleted._id,
      productPremium._id,
      ...fillers.map((product) => product._id as Types.ObjectId)
    )

    // ---- 1) searchProducts ----
    const searchInStock = await searchProductsForAssistant({ query: SUFFIX })
    const inStockIds = searchInStock.map((product) => product.id).sort()

    assert(
      searchInStock.length === 2 &&
        inStockIds.join(",") ===
          [String(productA._id), String(productPremium._id)].sort().join(","),
      `searchProducts devuelve solo productos activos, sin soft delete y con stock (devolvió ${searchInStock.length})`
    )

    const referenceA = searchInStock.find((product) => product.id === String(productA._id))

    assert(
      referenceA?.name === productA.name &&
        referenceA.slug === productA.slug &&
        referenceA.price === 1000 &&
        referenceA.discountPrice === 800 &&
        referenceA.stock === 5 &&
        referenceA.category?.id === String(category._id) &&
        referenceA.category?.name === category.name &&
        referenceA.category?.slug === category.slug,
      "Cada resultado trae id, nombre, slug, precio, precio de oferta, stock y la categoría populada"
    )

    const searchAll = await searchProductsForAssistant({ query: SUFFIX, inStockOnly: false })
    const allIds = searchAll.map((product) => product.id).sort()

    assert(
      allIds.join(",") ===
        [
          String(productA._id),
          String(productOutOfStock._id),
          String(productPremium._id)
        ].sort().join(","),
      "Con inStockOnly: false se suman los productos sin stock, pero nunca los inactivos ni los eliminados"
    )

    const searchTags = await searchProductsForAssistant({ query: `${SUFFIX} gamer` })

    assert(
      searchTags.length === 1 && searchTags[0].id === String(productA._id),
      "La búsqueda por texto mira nombre, tags y descripción: con varias palabras tienen que coincidir todas"
    )

    const searchCheap = await searchProductsForAssistant({ query: SUFFIX, maxPrice: 900 })

    assert(
      searchCheap.length === 1 && searchCheap[0].id === String(productA._id),
      "maxPrice se compara contra el precio final: la notebook de $1000 con oferta de $800 entra en un tope de $900"
    )

    const searchTooCheap = await searchProductsForAssistant({ query: SUFFIX, maxPrice: 799.99 })

    assert(
      searchTooCheap.length === 0,
      "El precio de oferta manda para el tope: con $799.99 no entra ningún producto"
    )

    const expectedByCategory = [String(productA._id), String(productPremium._id)].sort().join(",")
    const bySlug = await searchProductsForAssistant({ category: category.slug })
    const byName = await searchProductsForAssistant({ category: category.name })
    const byId = await searchProductsForAssistant({ category: String(category._id) })

    assert(
      bySlug.map((product) => product.id).sort().join(",") === expectedByCategory &&
        byName.map((product) => product.id).sort().join(",") === expectedByCategory &&
        byId.map((product) => product.id).sort().join(",") === expectedByCategory,
      "El filtro de categoría funciona con el slug, el nombre y el id (y solo trae productos con stock)"
    )

    const unknownCategory = await searchProductsForAssistant({ category: `no-existe-${SUFFIX}` })

    assert(unknownCategory.length === 0, "Una categoría inexistente devuelve una lista vacía")

    const bulkSearch = await searchProductsForAssistant({ category: bulkCategory.slug })

    assert(
      bulkSearch.length === TOOL_SEARCH_PRODUCTS_LIMIT,
      `searchProducts nunca devuelve más de ${TOOL_SEARCH_PRODUCTS_LIMIT} productos (en la categoría hay ${fillers.length} y devolvió ${bulkSearch.length})`
    )

    // ---- 2) getProductDetail ----
    const detailBySlug = await getProductDetailForAssistant(productA.slug)
    const detailById = await getProductDetailForAssistant(String(productA._id))

    const isDetailOfA = (detail: AiProductDetail | null): boolean =>
      detail?.id === String(productA._id) &&
      detail.name === productA.name &&
      detail.description === productA.description &&
      detail.stock === 5 &&
      detail.price === 1000 &&
      detail.discountPrice === 800 &&
      detail.discountPercent === 20 &&
      detail.tags.join(",") === "gamer" &&
      detail.category?.slug === category.slug

    assert(
      isDetailOfA(detailBySlug) && isDetailOfA(detailById),
      "getProductDetail trae descripción, stock, precio, descuento, tags y categoría, tanto por slug como por id"
    )

    const detailOutOfStock = await getProductDetailForAssistant(productOutOfStock.slug)

    assert(
      detailOutOfStock?.stock === 0,
      "Un producto sin stock se puede consultar: el stock 0 le avisa al modelo que no está disponible"
    )

    const detailInactive = await getProductDetailForAssistant(productInactive.slug)
    const detailDeleted = await getProductDetailForAssistant(productDeleted.slug)
    const detailUnknown = await getProductDetailForAssistant(`no-existe-${SUFFIX}`)

    assert(
      detailInactive === null && detailDeleted === null && detailUnknown === null,
      "getProductDetail devuelve null para productos inactivos, eliminados o inexistentes"
    )

    // ---- 3) getMyOrders ----
    const user = await User.create({
      email: `verify-ai-tools-${SUFFIX}@test.com`,
      password: "verify1234",
      name: "Verify AI Tools"
    })

    const otherUser = await User.create({
      email: `verify-ai-tools-other-${SUFFIX}@test.com`,
      password: "verify1234",
      name: "Verify AI Tools Otro"
    })

    userIds.push(user._id, otherUser._id)

    // Crea un pedido con una fecha de alta controlada: index 0 es el más nuevo
    const buildOrder = async (options: {
      user: Types.ObjectId | null
      index: number
    }): Promise<{ orderNumber: string; lastUpdate: Date }> => {
      const orderNumber = `AIV-${SUFFIX}-${options.index}`
      const createdAt = new Date(Date.now() - (options.index + 1) * 60 * 1000)
      const lastUpdate = new Date(createdAt.getTime() + 30 * 60 * 1000)

      orderNumbers.push(orderNumber)

      const order = await Order.create({
        orderNumber,
        user: options.user,
        buyer: { name: "Comprador IA", email: `buyer-${SUFFIX}@test.com`, phone: "1112345678" },
        shippingAddress: {
          street: "Calle Falsa",
          number: "123",
          postalCode: "1000",
          city: "CABA",
          province: "Buenos Aires"
        },
        items: [{ productId: productA._id, name: productA.name, price: 800, quantity: 2 }],
        subtotal: 1600,
        total: 1600,
        status: "shipped",
        paymentMethod: "transfer",
        history: [
          { status: "pending", date: createdAt },
          { status: "shipped", date: lastUpdate }
        ]
      })

      // Se fija el createdAt con el driver (sin pasar por mongoose) para que el
      // orden de los pedidos sea determinista
      await Order.collection.updateOne(
        { _id: order._id },
        { $set: { createdAt, updatedAt: createdAt } }
      )

      return { orderNumber, lastUpdate }
    }

    const userOrders: Array<{ orderNumber: string; lastUpdate: Date }> = []

    for (let index = 0; index < TOOL_MY_ORDERS_LIMIT + 1; index += 1) {
      userOrders.push(await buildOrder({ user: user._id, index }))
    }

    const otherOrder = await buildOrder({ user: otherUser._id, index: 100 })
    const guestOrder = await buildOrder({ user: null, index: 101 })

    const myOrders: AiOrderSummary[] = await getMyOrdersForAssistant(String(user._id))

    assert(
      myOrders.length === TOOL_MY_ORDERS_LIMIT,
      `getMyOrders devuelve como máximo ${TOOL_MY_ORDERS_LIMIT} pedidos (devolvió ${myOrders.length})`
    )

    assert(
      myOrders.map((order) => order.orderNumber).join(",") ===
        userOrders
          .slice(0, TOOL_MY_ORDERS_LIMIT)
          .map((order) => order.orderNumber)
          .join(","),
      "getMyOrders trae solo los pedidos del usuario, del más nuevo al más viejo"
    )

    assert(
      myOrders[0].status === "shipped" &&
        myOrders[0].total === 1600 &&
        myOrders[0].paymentMethod === "transfer" &&
        myOrders[0].items.length === 1 &&
        myOrders[0].items[0].name === productA.name &&
        myOrders[0].items[0].quantity === 2 &&
        myOrders[0].items[0].unitPrice === 800,
      "Cada pedido trae estado, total, medio de pago y sus productos con cantidad y precio"
    )

    assert(
      myOrders[0].createdAt instanceof Date &&
        myOrders[0].createdAt.getTime() < Date.now() &&
        myOrders[0].lastUpdate instanceof Date &&
        myOrders[0].lastUpdate.getTime() === userOrders[0].lastUpdate.getTime(),
      "Cada pedido trae la fecha de alta y la del último cambio de estado"
    )

    const unknownUserOrders = await getMyOrdersForAssistant(String(new Types.ObjectId()))
    const invalidUserOrders = await getMyOrdersForAssistant("no-es-un-id")

    assert(
      unknownUserOrders.length === 0 && invalidUserOrders.length === 0,
      "Un usuario sin pedidos (o un id inválido) devuelve una lista vacía, no un error"
    )

    assert(
      myOrders.every(
        (order) =>
          order.orderNumber !== otherOrder.orderNumber &&
          order.orderNumber !== guestOrder.orderNumber
      ),
      "Los pedidos de otros usuarios y los de invitado no se mezclan con los propios"
    )

    // ---- 4) getMyCart ----
    await Cart.create({
      user: user._id,
      items: [
        // Se agregó con el precio de lista y hoy está de oferta: precio cambiado
        { product: productA._id, quantity: 2, priceSnapshot: 1000 },
        // Producto desactivado después de agregarlo: ya no se puede comprar
        { product: productInactive._id, quantity: 1, priceSnapshot: 500 }
      ]
    })

    const cart: AiCartSummary = await getMyCartForAssistant(String(user._id))

    assert(
      cart.items.length === 1 &&
        cart.items[0].productId === String(productA._id) &&
        cart.items[0].name === productA.name &&
        cart.items[0].quantity === 2 &&
        cart.items[0].unitPrice === 800 &&
        cart.items[0].lineTotal === 1600 &&
        cart.items[0].availableStock === 5 &&
        cart.items[0].priceChanged === true &&
        cart.subtotal === 1600 &&
        cart.totalQuantity === 2,
      "getMyCart devuelve los ítems con el precio actual, el total por línea, el subtotal y si el precio cambió"
    )

    assert(
      cart.unavailableItems.length === 1 &&
        cart.unavailableItems[0].productId === String(productInactive._id) &&
        cart.unavailableItems[0].name === productInactive.name &&
        cart.warnings.some((warning) => warning.includes(productA.name)) &&
        cart.warnings.some((warning) => warning.includes(productInactive.name)),
      "getMyCart separa lo que ya no se puede comprar y avisa los cambios de precio"
    )

    const emptyCart = await getMyCartForAssistant(String(otherUser._id))

    assert(
      emptyCart.items.length === 0 &&
        emptyCart.unavailableItems.length === 0 &&
        emptyCart.subtotal === 0 &&
        emptyCart.totalQuantity === 0 &&
        emptyCart.warnings.length === 0,
      "Un usuario sin carrito recibe un resumen vacío"
    )

    const invalidUserCart = await getMyCartForAssistant("no-es-un-id")

    assert(
      invalidUserCart.subtotal === 0 && invalidUserCart.items.length === 0,
      "Un id de usuario inválido devuelve un carrito vacío, no un error"
    )

    // ---- 5) set de herramientas ----
    const guestTools = createAssistantTools({ userId: null })
    const guestToolNames = Object.keys(guestTools).sort()

    assert(
      guestToolNames.join(",") === "getProductDetail,searchProducts",
      `Un invitado solo tiene las herramientas de productos (tuvo: ${guestToolNames.join(", ")})`
    )

    assert(
      !("getMyOrders" in guestTools) && !("getMyCart" in guestTools),
      "Sin usuario autenticado no existen getMyOrders ni getMyCart"
    )

    const collected: AiProductReference[] = []
    const authTools = createAssistantTools({
      userId: String(user._id),
      onProductsReferenced: (products) => collected.push(...products)
    })

    assert(
      Object.keys(authTools).sort().join(",") ===
        "getMyCart,getMyOrders,getProductDetail,searchProducts",
      "Con usuario autenticado se habilitan las cuatro herramientas"
    )

    // El set autenticado es una unión de tipos (invitado | autenticado): para
    // ejecutar cada herramienta se accede por nombre
    interface RunnableTool {
      execute?: (input: unknown, options: { toolCallId: string; messages: never[] }) => unknown
    }

    const runTool = async (name: string, input: unknown): Promise<unknown> => {
      const runnable = (authTools as unknown as Record<string, RunnableTool | undefined>)[name]

      if (!runnable?.execute) {
        throw new Error(`❌ La herramienta ${name} no está disponible con usuario autenticado`)
      }

      return await runnable.execute(input, {
        toolCallId: `verify-ai-tools-${SUFFIX}`,
        messages: []
      })
    }

    const searchOutput = (await runTool("searchProducts", { query: SUFFIX })) as {
      total: number
      products: AiProductReference[]
    }

    const detailOutput = (await runTool("getProductDetail", {
      productIdOrSlug: productPremium.slug
    })) as { product: AiProductDetail | null }

    const ordersOutput = (await runTool("getMyOrders", {})) as {
      total: number
      orders: AiOrderSummary[]
    }

    const cartOutput = (await runTool("getMyCart", {})) as AiCartSummary

    assert(
      searchOutput.total === 2 &&
        searchOutput.products.length === 2 &&
        detailOutput.product?.id === String(productPremium._id) &&
        detailOutput.product?.description === productPremium.description &&
        ordersOutput.total === TOOL_MY_ORDERS_LIMIT &&
        ordersOutput.orders[0].orderNumber === userOrders[0].orderNumber &&
        cartOutput.subtotal === 1600,
      "Las herramientas ejecutan contra MongoDB y devuelven los datos que espera el modelo"
    )

    assert(
      collected.length === 3 &&
        collected[0].id === String(productA._id) &&
        collected[1].id === String(productPremium._id) &&
        collected[2].id === String(productPremium._id) &&
        Object.keys(collected[2]).sort().join(",") ===
          "category,discountPrice,id,name,price,slug,stock",
      "onProductsReferenced recibe lo de searchProducts y del detalle, siempre con la forma de AiProductReference"
    )

    let guestReferenced = 0
    const guestProductTools = createAssistantTools({
      onProductsReferenced: (products) => {
        guestReferenced += products.length
      }
    })

    assert(
      Object.keys(guestProductTools).length === 2 && guestReferenced === 0,
      "Armar el set de un invitado no avisa productos (todavía no se ejecutó ninguna herramienta)"
    )

    console.log("\n🎉 Herramientas del asistente verificadas")
  } finally {
    // Limpieza: se borra todo lo que creó el script, pase lo que pase
    if (orderNumbers.length > 0) {
      await Order.deleteMany({ orderNumber: { $in: orderNumbers } })
    }

    if (userIds.length > 0) {
      await Cart.deleteMany({ user: { $in: userIds } })
      await User.deleteMany({ _id: { $in: userIds } })
    }

    if (productIds.length > 0) {
      // Los productos temporales pueden haber quedado en carritos reales
      await Cart.updateMany({}, { $pull: { items: { product: { $in: productIds } } } })
      await Product.deleteMany({ _id: { $in: productIds } })
    }

    if (categoryIds.length > 0) {
      await Category.deleteMany({ _id: { $in: categoryIds } })
    }

    await mongoose.disconnect()
  }
}

main().catch((error) => {
  console.error("\n❌ Verificación fallida:", error)
  process.exit(1)
})
