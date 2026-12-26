interface IUserTokenPayload {
  id: string,
  email: string,
  role: "user" | "admin"
}

export default IUserTokenPayload