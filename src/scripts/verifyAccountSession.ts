// Verificación end-to-end de la Etapa 3A: cuenta y sesión de usuario.
//
// Levanta la app en un puerto libre, crea un usuario temporal y prueba por HTTP:
// /auth/me, PATCH /auth/me, cambio de contraseña, CRUD de direcciones,
// forgot-password / reset-password y el bloqueo de cuentas suspendidas.
// Al terminar borra el usuario que creó, así se puede correr las veces que
// haga falta contra la base de desarrollo.
//
// OJO: forgot-password intenta enviar un mail real. Si EMAIL_USER / EMAIL_PASS
// no están configurados, el endpoint responde 200 igual y loguea el link en
// consola (modo dev); el smoke test verifica el token directamente en la base.
//
// Uso:
//   npm run verify:account

import { AddressInfo } from "node:net"
import { createHash, randomBytes } from "node:crypto"
import mongoose from "mongoose"
// OJO: config/env es el primer import para que el .env esté cargado
import env from "../config/env"
import app from "../app"
import User from "../model/UserModel"

const SUFFIX = Date.now()
const PASSWORD = "verify1234"
const NEW_PASSWORD = "nuevaClave1234"

// Mismo hash que usa el controller: en la base se guarda SHA-256 del token
const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex")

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

  const email = `verify-account-${SUFFIX}@test.com`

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

  // Los campos de reset tienen select: false en el modelo: hay que pedirlos
  const getResetFields = () => {
    return User.findOne({ email }).select("+resetPasswordToken +resetPasswordExpires").lean()
  }

  try {
    // ---- registro y sesión ----
    let res = await api("POST", "/auth/register", { body: { email, password: PASSWORD } })

    assert(
      res.status === 201 &&
        res.body.data.active === true &&
        Array.isArray(res.body.data.addresses) &&
        res.body.data.addresses.length === 0,
      `POST /auth/register responde 201 con active: true y addresses: [] (dio ${res.status})`
    )
    assert(!("password" in res.body.data), "El registro no devuelve el hash de la contraseña")

    res = await api("POST", "/auth/login", { body: { email, password: PASSWORD } })

    assert(res.status === 200 && Boolean(res.body.token), "POST /auth/login devuelve token")

    let token: string = res.body.token

    res = await api("GET", "/auth/me")

    assert(res.status === 401, `GET /auth/me sin token responde 401 (dio ${res.status})`)

    res = await api("GET", "/auth/me", { token })

    assert(
      res.status === 200 &&
        res.body.data.email === email &&
        res.body.data.name === "" &&
        res.body.data.phone === "" &&
        res.body.data.role === "user" &&
        res.body.data.active === true &&
        res.body.data.addresses.length === 0,
      "GET /auth/me devuelve el perfil sanitizado con las direcciones"
    )
    assert(
      !JSON.stringify(res.body).includes("password") &&
        !JSON.stringify(res.body).includes("resetPassword"),
      "GET /auth/me no expone hash ni campos de recuperación"
    )

    // ---- PATCH /auth/me ----
    res = await api("PATCH", "/auth/me", {
      token,
      body: { name: "  Fede Verify  ", phone: "+54 11 5555-5555" }
    })

    assert(
      res.status === 200 &&
        res.body.data.name === "Fede Verify" &&
        res.body.data.phone === "+54 11 5555-5555",
      "PATCH /auth/me actualiza name (recortado) y phone"
    )

    res = await api("PATCH", "/auth/me", { token, body: {} })

    assert(res.status === 400, `PATCH /auth/me sin campos responde 400 (dio ${res.status})`)

    res = await api("PATCH", "/auth/me", { token, body: { phone: "no-es-un-telefono!!" } })

    assert(res.status === 400, `PATCH /auth/me con teléfono inválido responde 400 (dio ${res.status})`)

    res = await api("PATCH", "/auth/me", { token, body: { name: "Solo Nombre" } })

    assert(
      res.status === 200 &&
        res.body.data.name === "Solo Nombre" &&
        res.body.data.phone === "+54 11 5555-5555",
      "PATCH /auth/me con un solo campo no pisa el otro"
    )

    // ---- cambio de contraseña ----
    res = await api("POST", "/auth/change-password", {
      token,
      body: { currentPassword: "incorrecta1234", newPassword: NEW_PASSWORD }
    })

    assert(
      res.status === 400,
      `change-password con la contraseña actual incorrecta responde 400 (dio ${res.status})`
    )

    res = await api("POST", "/auth/change-password", {
      token,
      body: { currentPassword: PASSWORD, newPassword: PASSWORD }
    })

    assert(
      res.status === 400,
      `change-password con la misma contraseña responde 400 (dio ${res.status})`
    )

    res = await api("POST", "/auth/change-password", {
      token,
      body: { currentPassword: PASSWORD, newPassword: "corta" }
    })

    assert(
      res.status === 400,
      `change-password con la nueva contraseña débil responde 400 (dio ${res.status})`
    )

    res = await api("POST", "/auth/change-password", {
      token,
      body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }
    })

    assert(res.status === 200, `change-password válido responde 200 (dio ${res.status})`)

    res = await api("POST", "/auth/login", { body: { email, password: PASSWORD } })

    assert(res.status === 401, "La contraseña vieja ya no sirve para loguearse")

    res = await api("POST", "/auth/login", { body: { email, password: NEW_PASSWORD } })

    assert(
      res.status === 200 && Boolean(res.body.token),
      "La contraseña nueva sirve para loguearse"
    )

    token = res.body.token

    // ---- direcciones de envío ----
    res = await api("GET", "/users/me/addresses")

    assert(
      res.status === 401,
      `GET /users/me/addresses sin token responde 401 (dio ${res.status})`
    )

    res = await api("POST", "/users/me/addresses", {
      token,
      body: {
        alias: "Casa",
        street: "Av. Siempre Viva",
        number: "742",
        postalCode: "2000",
        city: "Rosario",
        province: "Santa Fe"
      }
    })

    assert(
      res.status === 201 &&
        res.body.data.length === 1 &&
        res.body.data[0].isDefault === true &&
        typeof res.body.data[0].id === "string" &&
        !("_id" in res.body.data[0]),
      `La primera dirección queda como predeterminada y con id (dio ${res.status})`
    )

    const casaId: string = res.body.data[0].id

    res = await api("POST", "/users/me/addresses", { token, body: { alias: "Casa" } })

    assert(
      res.status === 400,
      `POST /users/me/addresses con datos incompletos responde 400 (dio ${res.status})`
    )

    res = await api("POST", "/users/me/addresses", {
      token,
      body: {
        alias: "Trabajo",
        street: "Calle Falsa",
        number: "123",
        apartment: "4B",
        postalCode: "1000",
        city: "CABA",
        province: "CABA",
        isDefault: true
      }
    })

    assert(
      res.status === 201 &&
        res.body.data.length === 2 &&
        res.body.data.filter((address: any) => address.isDefault).length === 1 &&
        res.body.data.find((address: any) => address.alias === "Trabajo").isDefault === true,
      "Marcar isDefault en la segunda quita el flag de la primera"
    )

    const trabajoId: string = res.body.data.find((address: any) => address.alias === "Trabajo").id

    res = await api("PATCH", `/users/me/addresses/${casaId}`, {
      token,
      body: { city: "Rosario Centro", apartment: "Piso 2" }
    })

    assert(
      res.status === 200 &&
        res.body.data.find((address: any) => address.id === casaId).city === "Rosario Centro" &&
        res.body.data.find((address: any) => address.id === casaId).apartment === "Piso 2" &&
        res.body.data.find((address: any) => address.id === casaId).isDefault === false,
      `PATCH de dirección pisa solo los campos enviados (dio ${res.status})`
    )

    res = await api("PATCH", "/users/me/addresses/no-es-un-id", { token, body: { city: "X" } })

    assert(
      res.status === 400,
      `PATCH con addressId inválido responde 400 (dio ${res.status})`
    )

    res = await api("PATCH", `/users/me/addresses/${new mongoose.Types.ObjectId()}`, {
      token,
      body: { city: "X" }
    })

    assert(
      res.status === 404,
      `PATCH con addressId inexistente responde 404 (dio ${res.status})`
    )

    res = await api("PATCH", `/users/me/addresses/${casaId}`, { token, body: {} })

    assert(res.status === 400, `PATCH de dirección sin campos responde 400 (dio ${res.status})`)

    res = await api("PATCH", `/users/me/addresses/${trabajoId}`, {
      token,
      body: { isDefault: false }
    })

    assert(
      res.status === 200 &&
        res.body.data.find((address: any) => address.id === casaId).isDefault === true &&
        res.body.data.find((address: any) => address.id === trabajoId).isDefault === false,
      "Desmarcar la predeterminada promueve a la otra dirección"
    )

    res = await api("DELETE", `/users/me/addresses/${new mongoose.Types.ObjectId()}`, { token })

    assert(
      res.status === 404,
      `DELETE con addressId inexistente responde 404 (dio ${res.status})`
    )

    res = await api("DELETE", `/users/me/addresses/${casaId}`, { token })

    assert(
      res.status === 200 &&
        res.body.data.length === 1 &&
        res.body.data[0].alias === "Trabajo" &&
        res.body.data[0].isDefault === true,
      "Borrar la predeterminada promueve a la que queda"
    )

    res = await api("GET", "/auth/me", { token })

    assert(
      res.status === 200 &&
        res.body.data.addresses.length === 1 &&
        res.body.data.addresses[0].alias === "Trabajo",
      "GET /auth/me devuelve las direcciones guardadas"
    )

    // ---- recuperación de contraseña ----
    res = await api("POST", "/auth/forgot-password", {
      body: { email: `no-existe-${SUFFIX}@test.com` }
    })

    const forgotUnknownMessage = res.body.message

    assert(
      res.status === 200,
      `forgot-password con un email inexistente responde 200 (dio ${res.status})`
    )

    res = await api("POST", "/auth/forgot-password", { body: { email } })

    assert(
      res.status === 200 && res.body.message === forgotUnknownMessage,
      "forgot-password responde igual exista o no el email (no filtra usuarios)"
    )

    const pending = await getResetFields()

    assert(
      typeof pending?.resetPasswordToken === "string" &&
        /^[a-f0-9]{64}$/.test(pending.resetPasswordToken),
      "forgot-password guarda en la base el hash SHA-256 del token (no el token en claro)"
    )

    const expiresAt = pending?.resetPasswordExpires
      ? new Date(pending.resetPasswordExpires)
      : null

    assert(
      expiresAt !== null && expiresAt.getTime() > Date.now(),
      "forgot-password guarda un vencimiento futuro para el token"
    )

    res = await api("POST", "/auth/reset-password", {
      body: { token: randomBytes(32).toString("hex"), newPassword: "reseteada1234" }
    })

    assert(
      res.status === 400,
      `reset-password con un token inventado responde 400 (dio ${res.status})`
    )

    // Token conocido para poder probar el flujo completo sin leer el mail
    const knownToken = randomBytes(32).toString("hex")

    await User.updateOne(
      { email },
      {
        $set: {
          resetPasswordToken: hashToken(knownToken),
          resetPasswordExpires: new Date(Date.now() - 60_000)
        }
      }
    )

    res = await api("POST", "/auth/reset-password", {
      body: { token: knownToken, newPassword: "reseteada1234" }
    })

    assert(res.status === 400, `reset-password con token vencido responde 400 (dio ${res.status})`)

    await User.updateOne(
      { email },
      {
        $set: {
          resetPasswordToken: hashToken(knownToken),
          resetPasswordExpires: new Date(Date.now() + 10 * 60_000)
        }
      }
    )

    res = await api("POST", "/auth/reset-password", {
      body: { token: knownToken, newPassword: "reseteada1234" }
    })

    assert(res.status === 200, `reset-password válido responde 200 (dio ${res.status})`)

    res = await api("POST", "/auth/reset-password", {
      body: { token: knownToken, newPassword: "otraClave1234" }
    })

    assert(
      res.status === 400,
      `El token es de un solo uso: reusarlo responde 400 (dio ${res.status})`
    )

    const afterReset = await getResetFields()

    assert(
      !afterReset?.resetPasswordToken && !afterReset?.resetPasswordExpires,
      "Al resetear la contraseña se limpian el hash y el vencimiento del token"
    )

    res = await api("POST", "/auth/login", { body: { email, password: NEW_PASSWORD } })

    assert(res.status === 401, "La contraseña anterior al reset ya no sirve")

    res = await api("POST", "/auth/login", { body: { email, password: "reseteada1234" } })

    assert(
      res.status === 200 && Boolean(res.body.token),
      "La contraseña reseteada sirve para loguearse"
    )

    token = res.body.token

    // ---- cuenta suspendida ----
    await User.updateOne({ email }, { $set: { active: false } })

    res = await api("GET", "/auth/me", { token })

    assert(
      res.status === 403,
      `Una cuenta suspendida no puede usar la sesión: 403 (dio ${res.status})`
    )

    res = await api("POST", "/auth/login", { body: { email, password: "reseteada1234" } })

    assert(
      res.status === 403,
      `Una cuenta suspendida no puede loguearse: 403 (dio ${res.status})`
    )

    res = await api("POST", "/auth/forgot-password", { body: { email } })

    assert(
      res.status === 200,
      `forgot-password con cuenta suspendida responde 200 (dio ${res.status})`
    )

    console.log("\n🎉 Todo OK: perfil, sesión, direcciones y recuperación de contraseña")
  } finally {
    await User.deleteMany({ email })
    server.close()
    await mongoose.disconnect()
  }
}

main().catch((error) => {
  console.error("\n💥 Falló la verificación:", error instanceof Error ? error.message : error)
  process.exit(1)
})
