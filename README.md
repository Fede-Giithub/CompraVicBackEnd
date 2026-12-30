# CompraVicBackEnd

Backend de la tienda online **CompraVic**: catálogo de productos, autenticación con JWT,
reseñas y favoritos de usuarios, carrito y órdenes de compra, asistente virtual con IA y
envío de correos.

## Stack

- Node.js + TypeScript + Express 5
- MongoDB + Mongoose 8
- JWT (`jsonwebtoken`) + `bcryptjs`
- Zod 4 (validación de datos y de variables de entorno)
- Multer (subida de imágenes a `/uploads`)
- Nodemailer (Gmail)
- Mercado Pago Checkout Pro (SDK oficial `mercadopago`)
- Vercel AI SDK + OpenRouter (`ai`, `@ai-sdk/openai`)
- `helmet`, `cors`, `express-rate-limit`, `morgan`

## Cómo correrlo

```bash
npm install
cp src/.env.example src/.env   # completar URI_DB y JWT_SECRET como mínimo
npm run dev                    # ts-node-dev, recarga automática
```

| Script          | Qué hace                                                      |
| --------------- | ------------------------------------------------------------- |
| `npm run dev`   | Levanta el servidor en modo desarrollo                        |
| `npm run build` | Compila TypeScript a `/dist`                                  |
| `npm start`     | Corre la build compilada (`dist/index.js`)                    |
| `npm run migrate:catalog` | Normaliza categorías/imágenes e índices del catálogo (acepta `--dry-run`) |
| `npm run verify:reviews`  | Prueba end-to-end de reseñas y favoritos contra la base local (crea y borra sus propios datos) |
| `npm run verify:cart`     | Prueba end-to-end del carrito persistente (invitado, usuario y merge) contra la base local |
| `npm run verify:orders`   | Prueba end-to-end de las órdenes de compra (stock, envío, permisos y cancelación) contra la base local |
| `npm run verify:payments` | Prueba end-to-end de los pagos con Mercado Pago (preferencia, firma del webhook, idempotencia y orden pagada) contra la base local, con un Mercado Pago simulado |

## Variables de entorno

Están todas documentadas en [`src/.env.example`](src/.env.example).
Al arrancar, `src/config/env.ts` valida las variables con Zod y **corta el proceso**
si falta una obligatoria (`URI_DB`, `JWT_SECRET`) o si tiene un formato inválido.

| Variable                          | Obligatoria | Default | Descripción                                    |
| --------------------------------- | ----------- | ------- | ---------------------------------------------- |
| `URI_DB`                          | sí          | —       | Cadena de conexión de MongoDB                  |
| `JWT_SECRET`                      | sí          | —       | Secreto para firmar los tokens (mín. 16 chars) |
| `JWT_EXPIRES_IN`                  | no          | `1h`    | Vigencia del token (`15m`, `1h`, `7d`, ...)    |
| `PORT`                            | no          | `3000`  | Puerto del servidor                            |
| `CORS_ORIGINS`                    | no          | (todos) | Orígenes permitidos, separados por coma        |
| `MAX_UPLOAD_MB`                   | no          | `5`     | Tamaño máximo de imagen                        |
| `SHIPPING_FLAT_COST`              | no          | `1500`  | Costo fijo de envío de las órdenes             |
| `FREE_SHIPPING_THRESHOLD`         | no          | `50000` | Subtotal desde el que el envío es gratis (`0` = siempre gratis) |
| `AUTH_RATE_LIMIT_MAX` / `_WINDOW_MINUTES` | no   | `10` / `15` | Límite de `/auth/*`                         |
| `EMAIL_RATE_LIMIT_MAX` / `_WINDOW_MINUTES` | no  | `5` / `60`  | Límite de `/email/send`                     |
| `AI_RATE_LIMIT_MAX` / `_WINDOW_MINUTES` | no      | `5` / `5`   | Límite de `/ai/chat`                        |
| `EMAIL_USER` / `EMAIL_PASS`       | no          | —       | Casilla de Gmail (contraseña de aplicación)    |
| `OPENROUTER_API_KEY`              | no          | —       | API key de OpenRouter                          |
| `OPENROUTER_MODEL`                | no          | modelo free | Modelo que usa el asistente               |
| `MP_ACCESS_TOKEN`                 | no          | —       | Access token de Mercado Pago; sin él `POST /payments/preference` responde 503 y el webhook ignora las notificaciones |
| `MP_WEBHOOK_SECRET`               | no          | —       | Secreto para validar la firma `x-signature` del webhook (vacío = no se valida, solo desarrollo) |
| `APP_BASE_URL`                    | no          | `http://localhost:3000` | URL pública de este backend: `notification_url` del webhook y URL absoluta de las imágenes de la preferencia |
| `FRONTEND_URL`                    | no          | `http://localhost:5173` | URL del front: a dónde vuelve el comprador después de pagar (`back_urls`) |

## Endpoints

### Productos — `/products`

| Método   | Ruta                      | Auth  | Descripción                                                    |
| -------- | ------------------------- | ----- | -------------------------------------------------------------- |
| `GET`    | `/products`               | —     | Lista paginada de productos activos (ver parámetros abajo)     |
| `GET`    | `/products/suggestions`   | —     | Autocompletado: `?q=` (mínimo 2 caracteres) y `?limit=` (1-8)  |
| `GET`    | `/products/admin/all`     | admin | Listado completo del panel: incluye inactivos, sin paginar     |
| `GET`    | `/products/:id`           | —     | Un producto por id (solo activos y no eliminados)              |
| `GET`    | `/products/:id/reviews`   | —     | Reseñas del producto, paginadas (`?page=&limit=`)              |
| `POST`   | `/products/:id/reviews`   | usuario | Publica una reseña (`rating` 1-5 y `comment` opcional)        |
| `POST`   | `/products`               | admin | Crea un producto (`multipart/form-data`, imágenes en `img` o `images`) |
| `PATCH`  | `/products/:id`           | admin | Actualiza campos (los que no se envían no se tocan)            |
| `PATCH`  | `/products/:id/restore`   | admin | Deshace el soft delete (`deletedAt: null`, `active: true`)     |
| `DELETE` | `/products/:id`           | admin | Soft delete: marca `deletedAt` y `active: false`               |
| `DELETE` | `/products/:id?hard=true` | admin | Borra el documento y los archivos locales de `/uploads`        |

#### `GET /products` — paginación, orden y filtros

| Parámetro             | Default      | Detalle                                                                                                                                     |
| --------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `q`                   | —            | Búsqueda de texto libre (índice text sobre `name`, `description` y `tags`, idioma español). Coincide por palabra, no por prefijo             |
| `name`                | —            | Búsqueda parcial por nombre (case-insensitive, regex escapado)                                                                              |
| `category`            | —            | Slug, nombre u ObjectId de la categoría. Si no existe se devuelve lista vacía (200)                                                         |
| `stock`               | —            | Stock exacto (entero ≥ 0)                                                                                                                   |
| `inStock`             | —            | `true` = solo productos con `stock > 0`. Se combina con `stock` (`inStock=true&stock=0` no devuelve nada)                                    |
| `minPrice`/`maxPrice` | —            | Rango de precio (`minPrice > maxPrice` → 400)                                                                                               |
| `featured`            | —            | `true` / `false`                                                                                                                            |
| `tags`                | —            | Uno o varios separados por coma (`tags=gamer,audio`), repetidos (`?tags=a&tags=b`) o JSON array. Devuelve productos con alguno de los tags     |
| `page`                | `1`          | Página (entero ≥ 1)                                                                                                                         |
| `limit`               | `12`         | Tamaño de página (1 a 50)                                                                                                                   |
| `sort`                | `-createdAt` | `price`, `-price`, `createdAt`, `-createdAt` o `name`                                                                                       |

Los filtros vacíos (`?name=&stock=&page=`) se ignoran. Los productos con `active: false` o `deletedAt` nunca aparecen. La respuesta incluye la paginación:

```jsonc
{
  "success": true,
  "data": [ /* productos con la categoría populada */ ],
  "meta": { "page": 1, "limit": 12, "total": 20, "pages": 2 }
}
```

#### `GET /products/suggestions?q=not&limit=6`

`q` es obligatorio y necesita al menos 2 caracteres; `limit` va de 1 a 8 (default 6). Primero se listan los nombres que **empiezan** con lo escrito y después los que lo contienen en el nombre o en algún tag, sin repetir. Pensado para el autocomplete del front (por eso usa regex y no el índice text, que no matchea prefijos).

```jsonc
{
  "success": true,
  "data": [
    {
      "id": "6751f0c2a1b2c3d4e5f60718",
      "name": "Notebook Gamer Pro",
      "slug": "notebook-gamer-pro",
      "price": 1500,
      "discountPrice": null, // precio de oferta o null
      "discountPercent": 0,
      "image": "archivo.jpg" // imagen de menor "order" o null
    }
  ]
}
```

#### `GET /products/admin/all`

Acepta los mismos filtros y `sort` (opcional) que `GET /products`, pero sin paginación: devuelve todo (el panel lo necesita así). Incluye productos inactivos; los eliminados solo aparecen con `?includeDeleted=true`. Respuesta: `{ success, data }`.

#### Soft delete

`DELETE /products/:id` no borra el documento: marca `deletedAt` y `active: false` y conserva las imágenes. El producto desaparece de las rutas públicas (`/products`, `/products/:id`, `/products/suggestions`) pero sigue en `/products/admin/all?includeDeleted=true` y se puede restaurar con `PATCH /products/:id/restore`. Para borrarlo de verdad (documento + archivos locales de `/uploads`) hay que usar `DELETE /products/:id?hard=true`.

#### Índices

`Product` define los índices `product_text_search` (text: `name` 10, `description` 5, `tags` 1, español) y los de apoyo `{ deletedAt, active, createdAt }`, `{ deletedAt, active, price }` y `{ deletedAt, active, tags }`. Se crean solos al conectar (`autoIndex` de Mongoose) y se pueden verificar/crear con `npm run migrate:catalog`.

### Reseñas — `/products/:id/reviews` y `/reviews/:id`

| Método   | Ruta                     | Auth    | Descripción                                                        |
| -------- | ------------------------ | ------- | ------------------------------------------------------------------ |
| `GET`    | `/products/:id/reviews`  | —       | Reseñas aprobadas del producto, paginadas y más nuevas primero      |
| `POST`   | `/products/:id/reviews`  | usuario | Publica una reseña (`rating` 1-5, `comment` opcional hasta 500)     |
| `PATCH`  | `/reviews/:id`           | autor o admin | Edita `rating` y/o `comment` de una reseña                     |
| `DELETE` | `/reviews/:id`           | autor o admin | Elimina una reseña                                             |

- Cada usuario tiene **una sola reseña por producto**: el modelo `Review` tiene el índice único `{ user: 1, product: 1 }` y un segundo POST responde `409`.
- `Product.ratingAverage` (0 a 5, redondeado a 1 decimal) y `Product.ratingCount` se recalculan desde cero con `recalculateProductRating` (`services/reviewService.ts`) cada vez que una reseña se **crea, edita o elimina**; sin reseñas vuelven a `0`.
- El listado es público y no expone el email del autor: se devuelve `user: { _id, name }`, donde `name` es la parte local del email.
- `GET /products/:id/reviews?page=1&limit=12` acepta `page` (≥ 1) y `limit` (1 a 50, default 12) y responde con `meta: { page, limit, total, pages }`.

```jsonc
// POST /products/:id/reviews  ->  { "rating": 5, "comment": "Excelente" }
{
  "success": true,
  "data": {
    "_id": "6751f0c2a1b2c3d4e5f60718",
    "user": { "_id": "6751f0c2a1b2c3d4e5f60700", "name": "federico" },
    "product": "6751f0c2a1b2c3d4e5f60719",
    "rating": 5,
    "comment": "Excelente",
    "approved": true,
    "createdAt": "2026-01-05T12:00:00.000Z",
    "updatedAt": "2026-01-05T12:00:00.000Z"
  }
}
```

### Favoritos — `/users/me/favorites`

| Método | Ruta                                    | Auth    | Descripción                                                  |
| ------ | --------------------------------------- | ------- | ------------------------------------------------------------ |
| `GET`  | `/users/me/favorites`                   | usuario | Productos favoritos, populados (categoría incluida) y solo los activos |
| `POST` | `/users/me/favorites/:productId`        | usuario | **Toggle**: si el producto ya está lo quita y, si no está, lo agrega |

- En `User` se guardan solo las referencias (`favorites: [ObjectId -> Product]`), así los precios y bajas del catálogo se reflejan solos.
- El `GET` descarta los productos inactivos o con soft delete (y los que ya no existen) aunque sigan en el array.
- El `POST` responde `{ success: true, data: { productId, favorite: true|false, favoritesCount } }`; con un producto inexistente o no público responde `404`.
- Al borrar un producto con `DELETE /products/:id?hard=true` se limpian las reseñas del producto y la referencia en los favoritos de todos los usuarios.

### Carrito — `/cart`

El carrito se guarda en la base y se identifica de dos maneras: por el **token** del usuario
logueado (`Authorization: Bearer <token>`) o, si es un invitado, por el header
**`x-session-id`** (8 a 80 caracteres: letras, números, `. _ : -`). Si viene el token, manda el
usuario y el header se ignora.

| Método   | Ruta                           | Auth          | Descripción                                                              |
| -------- | ------------------------------ | ------------- | ------------------------------------------------------------------------ |
| `GET`    | `/cart`                        | opcional      | Carrito actual con subtotal, advertencias e ítems no disponibles         |
| `POST`   | `/cart/items`                  | opcional      | Agrega `{ productId, quantity }`; si el producto ya está, suma cantidad  |
| `PATCH`  | `/cart/items/:productId`       | opcional      | Cambia la cantidad (`{ quantity }`), con `0` el ítem se elimina          |
| `DELETE` | `/cart/items/:productId`       | opcional      | Quita el producto del carrito (idempotente)                              |
| `DELETE` | `/cart`                        | opcional      | Vacía el carrito completo                                                |
| `POST`   | `/cart/merge`                  | usuario       | Pasa el carrito invitado al del usuario: `{ sessionId }`                 |

- Todos los endpoints que escriben responden con el carrito completo ya actualizado; `POST /cart/merge` agrega además `merge: { merged, skipped, skippedItems }`.
- Cada ítem guarda una foto del precio (`priceSnapshot`) para poder avisar si cambió, pero el **subtotal siempre se calcula con el precio final actual** del producto: el carrito nunca cobra un precio viejo.
- `GET /cart` devuelve `unavailableItems` (productos inactivos, con soft delete o borrados) y `warnings`, que pueden ser `PRICE_CHANGED`, `INSUFFICIENT_STOCK` o `PRODUCT_UNAVAILABLE`. Los no disponibles no suman al subtotal.
- Cantidades: `quantity` va de 1 a 999 en `POST /cart/items`. Si se pasa el stock disponible responde `409`; con un producto inexistente o no público, `404`.
- `POST /cart/merge` suma las cantidades del invitado a las del usuario sin superar el stock ni el tope por producto, informa en `skippedItems` lo que no se pudo pasar (`INSUFFICIENT_STOCK` o `PRODUCT_UNAVAILABLE`) y **borra el carrito del invitado**.
- Un invitado sin `x-session-id` recibe un carrito vacío en `GET /cart` (no se crea nada en la base); en los endpoints que escriben eso es un `400`.
- Al borrar un producto con `DELETE /products/:id?hard=true` también se saca de todos los carritos.

```jsonc
// GET /cart (recortado)
{
  "success": true,
  "data": {
    "cartId": "6751f0c2a1b2c3d4e5f60718",
    "userId": null,
    "sessionId": "guest-9f2c1a77",
    "items": [
      {
        "productId": "6751f0c2a1b2c3d4e5f60719",
        "product": { "name": "Notebook Gamer Pro", "slug": "notebook-gamer-pro", "category": { "name": "Notebooks", "slug": "notebooks" } },
        "quantity": 2,
        "priceSnapshot": 1500, // precio cuando se agregó
        "currentPrice": 1350,  // precio final actual
        "lineTotal": 2700,
        "priceChanged": true,
        "availableStock": 8
      }
    ],
    "unavailableItems": [],
    "subtotal": 2700,
    "totalQuantity": 2,
    "warnings": [
      { "type": "PRICE_CHANGED", "productId": "6751f0c2a1b2c3d4e5f60719", "previousPrice": 1500, "currentPrice": 1350, "message": "..." }
    ]
  }
}
```

### Órdenes — `/orders`

Una orden nace del **carrito activo**: el del usuario del token o el del invitado identificado
con `x-session-id` (misma regla que `/cart`). Al crearla se guarda una foto inmutable de cada
producto, se descuenta el stock y se vacía el carrito.

| Método  | Ruta                     | Auth   | Descripción                                                        |
| ------- | ------------------------ | ------ | ------------------------------------------------------------------ |
| `POST`  | `/orders`                | opcional | Confirma la compra con el carrito activo (`201`)                 |
| `GET`   | `/orders/my`             | usuario | Órdenes del usuario logueado, paginadas (`?page=&limit=`)         |
| `GET`   | `/orders/:id`            | usuario | Detalle de una orden: solo el dueño o un admin                     |
| `GET`   | `/orders`                | admin  | Listado completo del panel (`?status=&page=&limit=`)               |
| `PATCH` | `/orders/:id/status`     | admin  | Cambia el estado (`{ status, note? }`); al cancelar reintegra stock |

- `POST /orders` recibe `{ buyer: { name, email, phone }, shippingAddress: { street, number, apartment?, postalCode, city, province }, paymentMethod: "mercadopago" | "transfer", paymentId? }`. El estado inicial siempre es `pending` y el número de orden es legible y único: `ORD-2026-0001` (contador atómico por año en la colección `counters`).
- Cada ítem guarda `productId`, `name`, `price`, `quantity` e `image`: el **precio final** (con oferta) y la imagen principal (la de menor `order`) del momento de la compra. Si después cambia el catálogo, el historial de la orden no cambia.
- `subtotal` se calcula con los precios del momento, `shippingCost` sale de `SHIPPING_FLAT_COST` / `FREE_SHIPPING_THRESHOLD` y `total = subtotal + shippingCost`.
- El stock se descuenta con un `findOneAndUpdate` condicional (`stock >= cantidad`), así dos compras simultáneas de la última unidad no la venden dos veces. Si un ítem no se puede descontar, se revierte lo ya descontado, se borra la orden recién creada y el carrito queda intacto.
- Si un producto del carrito está inactivo, con soft delete o sin stock, `POST /orders` responde `409` con el nombre del producto (no se descarta el ítem en silencio). Con el carrito vacío responde `400`.
- `PATCH /orders/:id/status` acepta `pending`, `paid`, `preparing`, `shipped`, `delivered` y `cancelled`. Cada cambio queda en `history` (`{ status, date, note }`). Pasar a `cancelled` **reintegra el stock** de todos los ítems; una orden cancelada ya no puede cambiar de estado (`409`), y repetir el estado actual también es `409`.
- Las órdenes de invitado tienen `user: null` (el comprador queda en `buyer`): su detalle solo lo ve un admin.
- Los listados devuelven `{ success, data, meta: { page, limit, total, pages } }`, ordenados de la más nueva a la más vieja.

```jsonc
// POST /orders (recortado)
{
  "success": true,
  "data": {
    "_id": "6751f0c2a1b2c3d4e5f60730",
    "orderNumber": "ORD-2026-0001",
    "user": "6751f0c2a1b2c3d4e5f60700",
    "buyer": { "name": "Federico", "email": "fede@mail.com", "phone": "+54 11 4444-5555" },
    "shippingAddress": { "street": "Av. Siempre Viva", "number": "742", "apartment": null, "postalCode": "1900", "city": "La Plata", "province": "Buenos Aires" },
    "items": [
      { "productId": "6751f0c2a1b2c3d4e5f60719", "name": "Notebook Gamer Pro", "price": 1350, "quantity": 2, "image": "/uploads/notebook-1.jpg" }
    ],
    "subtotal": 2700,
    "shippingCost": 1500,
    "total": 4200,
    "status": "pending",
    "paymentMethod": "transfer",
    "paymentId": null,
    "history": [{ "status": "pending", "date": "2026-01-05T12:00:00.000Z", "note": "Orden creada" }]
  }
}
```

### Autenticación — `/auth`

| Método | Ruta                  | Auth  | Descripción                                              |
| ------ | --------------------- | ----- | -------------------------------------------------------- |
| `POST` | `/auth/register`      | —     | Registro (`email`, `password`). Devuelve el usuario sin el hash |
| `POST` | `/auth/login`         | —     | Login. Devuelve `{ success, token, role }`               |
| `POST` | `/auth/create-admin`  | admin | Crea otro administrador                                  |

Las rutas protegidas esperan el header: `Authorization: Bearer <token>`.

### Otros

| Método | Ruta             | Descripción                                                 |
| ------ | ---------------- | ----------------------------------------------------------- |
| `GET`  | `/`              | Healthcheck (`{ status: true }`)                            |
| `POST` | `/ai/chat`       | Chat con el asistente virtual (`{ message }` → `{ reply }`) |
| `POST` | `/email/send`    | Formulario de contacto (`{ subject, email, message }`)      |
| `GET`  | `/uploads/:file` | Imágenes de los productos                                   |

## Formato de respuestas

```jsonc
// Éxito
{ "success": true, "data": { } }

// Error de validación (Zod): un array de mensajes por campo
{ "success": false, "error": { "email": ["El email no es válido"] } }

// Error del resto de los casos
{ "success": false, "error": "Producto no encontrado" }
```

El manejo de errores es centralizado (`src/middleware/errorMiddleware.ts`): los controllers
lanzan `AppError` (o un error de Zod) y el middleware decide el status HTTP.

## Estructura del proyecto

```
src/
  index.ts           # bootstrap: entorno -> conexión a Mongo -> listen
  app.ts             # configuración de Express (middlewares, rutas, errores)
  constants.ts
  config/
    env.ts           # carga y validación de variables de entorno
    paths.ts         # rutas absolutas (uploads, logs)
    mongodb.ts       # conexión a MongoDB
    emailConfig.ts   # transporter de nodemailer
    configai.ts      # cliente de OpenRouter
    logger.ts        # logs de acceso a archivo diario
  controllers/       # lógica de cada entidad
  errors/AppError.ts # error con status HTTP
  interfaces/        # tipos de los modelos y del token
  middleware/        # auth, roles, errores, rate limit, upload
  model/             # esquemas de Mongoose
  routes/            # routers de Express
  scripts/           # migrateCatalog (catálogo), verifyReviewsFavorites y verifyCart (pruebas e2e)
  services/          # lógica que no es un controller (email, recálculo de rating, carrito)
  templates/         # plantilla HTML del mail
  utils/             # helpers (cleanQuery, escapeRegex, escapeHtml, files, objectId, pricing, publicAuthorName, sanitizeUser)
  validators/        # esquemas de Zod
uploads/             # (se crea al vuelo) imágenes de productos
logs/                # (se crea al vuelo) logs de acceso
```

## Seguridad implementada

- Contraseñas con hash bcrypt; el hash nunca sale en las respuestas.
- JWT con expiración; en cada request protegida se revalida el usuario contra la base
  (si se borra el usuario o cambia de rol, el token viejo deja de servir).
- Roles con el middleware `requireRole("admin")` en las rutas.
- Validación de todos los datos de entrada con Zod (body y query params).
- Filtros de búsqueda con `escapeRegex` (evita inyección de regex / ReDoS).
- Rate limiting configurable en `/auth/*`, `/email/send` y `/ai/chat`.

- `helmet` para cabeceras de seguridad, CORS con allowlist opcional, límite de tamaño
  de body JSON y de imágenes (extensiones y MIME permitidos; SVG bloqueado).
- Al reemplazar o eliminar un producto se borra su imagen de `/uploads` (sin archivos huérfanos).
- El HTML del mail de contacto se escapa antes de enviarse.

