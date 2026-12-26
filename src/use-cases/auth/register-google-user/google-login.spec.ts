import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { RegisterGoogleUserUseCase } from "./use-case-register-google-user"
import { registerGoogleUserSchema } from "../../../zod/auth/register-google-user-params-schema"
const verify = vi.hoisted(() => vi.fn())
vi.mock("googleapis", () => ({ google: { auth: { OAuth2: class { verifyIdToken = verify } } } }))
vi.mock("../../../provider/access-token-provider", () => ({ AccessTokenProvider: class { execute = async () => "access" } }))
vi.mock("../../../provider/generate-refresh-token", () => ({ GenerateRefreshToken: class { execute = async () => ({ id: "r", userId: "u", expireIn: 2000000000 }) } }))
const claims = { sub: "subject", email: "test@example.org", email_verified: true, aud: "test-client", iss: "https://accounts.google.com", exp: 4102444800 }
const input = { googleToken: "test-token" }
const users = { getByGoogleId: vi.fn(), getByEmail: vi.fn(), register: vi.fn() }
const sessions = { create: vi.fn() }
const login = new RegisterGoogleUserUseCase(users as never, sessions as never)
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-client")
  vi.stubEnv("EVENTHUB_QA_EXISTING_ONLY", "0")
  verify.mockResolvedValue({ getPayload: () => claims })
  sessions.create.mockResolvedValue({ id: "s" })
})
afterEach(() => { vi.unstubAllEnvs() })
it("ignora dados do navegador e usa o vínculo verificado", async () => {
  users.getByGoogleId.mockResolvedValue({ id: "u", email: claims.email })
  const body = registerGoogleUserSchema.parse({ ...input, userData: { email: "another@example.org" } })
  expect(body).toEqual(input)
  await expect(login.execute(body)).resolves.toMatchObject({ accessToken: "access" })
  expect(verify).toHaveBeenCalledWith({ idToken: input.googleToken, audience: claims.aud })
  expect(users.getByGoogleId).toHaveBeenCalledWith("subject")
})
it.each([{ aud: "other" }, { email_verified: false }, { iss: "invalid" }, { exp: 1 }, { sub: "" }])("recusa claims inválidas %j", async invalid => {
  verify.mockResolvedValue({ getPayload: () => ({ ...claims, ...invalid }) })
  await expect(login.execute(input)).rejects.toMatchObject({ statusCode: 401 })
  expect(users.getByGoogleId).not.toHaveBeenCalled()
})
it("falha sem configuração ou se o verificador rejeitar", async () => {
  verify.mockRejectedValue(new Error())
  await expect(login.execute(input)).rejects.toMatchObject({ statusCode: 401 })
  vi.stubEnv("GOOGLE_CLIENT_ID", "")
  await expect(login.execute(input)).rejects.toMatchObject({ statusCode: 401 })
  expect(verify).toHaveBeenCalledTimes(1)
  expect(sessions.create).not.toHaveBeenCalled()
})
it("não vincula por e-mail nem aceita divergência", async () => {
  users.getByEmail.mockResolvedValue({ id: "u" })
  await expect(login.execute(input)).rejects.toMatchObject({ statusCode: 401 })
  users.getByGoogleId.mockResolvedValue({ email: "other@example.org" })
  await expect(login.execute(input)).rejects.toMatchObject({ statusCode: 401 })
  expect(users.register).not.toHaveBeenCalled()
  expect(sessions.create).not.toHaveBeenCalled()
})
it("preview não cadastra usuários", async () => {
  vi.stubEnv("EVENTHUB_QA_EXISTING_ONLY", "1")
  await expect(login.execute(input)).rejects.toMatchObject({ statusCode: 401 })
  expect(users.register).not.toHaveBeenCalled()
})
