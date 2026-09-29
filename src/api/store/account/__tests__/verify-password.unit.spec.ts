import { Modules } from "@medusajs/framework/utils"
import { NO_PASSWORD_MESSAGE, verifyPassword } from "../helpers"

function makeReq(opts: {
  /** What emailpass authenticate returns. */
  auth?: { success: boolean; authIdentity?: { id: string; app_metadata?: Record<string, unknown> } }
  /** emailpass provider identities for the email (with their auth identity). */
  passwordRows?: { id: string; auth_identity_id: string; auth_identity: { app_metadata: Record<string, unknown> } }[]
  session?: { auth_identity_id: string; actor_id: string }
}) {
  const authModule = {
    authenticate: jest.fn().mockResolvedValue(
      opts.auth ?? { success: true, authIdentity: { id: "authid_pw", app_metadata: { customer_id: "cus_1" } } }
    ),
    listProviderIdentities: jest.fn().mockResolvedValue(opts.passwordRows ?? []),
  }
  const req = {
    url: "/store/account",
    protocol: "https",
    auth_context: opts.session ?? { actor_id: "cus_1", auth_identity_id: "authid_pw" },
    scope: {
      resolve: (key: string) => {
        if (key === Modules.AUTH) return authModule
        throw new Error(`unexpected resolve(${key})`)
      },
    },
  }
  return { req, authModule }
}

const GOOGLE_SESSION = { actor_id: "cus_1", auth_identity_id: "authid_google" }

describe("verifyPassword", () => {
  it("accepts the right password on a password session", async () => {
    const { req } = makeReq({})
    await expect(verifyPassword(req as never, "a@b.gh", "secret")).resolves.toBeUndefined()
  })

  it("accepts the account's own password from a Google session", async () => {
    const { req } = makeReq({ session: GOOGLE_SESSION })
    await expect(verifyPassword(req as never, "a@b.gh", "secret")).resolves.toBeUndefined()
  })

  it("refuses a correct password that belongs to another account", async () => {
    const { req } = makeReq({
      session: GOOGLE_SESSION,
      auth: { success: true, authIdentity: { id: "authid_other", app_metadata: { customer_id: "cus_2" } } },
      passwordRows: [{ id: "p1", auth_identity_id: "authid_pw", auth_identity: { app_metadata: { customer_id: "cus_1" } } }],
    })
    await expect(verifyPassword(req as never, "a@b.gh", "secret")).rejects.toThrow("Incorrect password.")
  })

  it("says 'Incorrect password' for a wrong password on an account that has one", async () => {
    const { req } = makeReq({
      auth: { success: false },
      passwordRows: [{ id: "p1", auth_identity_id: "authid_pw", auth_identity: { app_metadata: { customer_id: "cus_1" } } }],
    })
    await expect(verifyPassword(req as never, "a@b.gh", "wrong")).rejects.toThrow("Incorrect password.")
  })

  it("tells a Google-only account to set a password first", async () => {
    const { req } = makeReq({ session: GOOGLE_SESSION, auth: { success: false }, passwordRows: [] })
    await expect(verifyPassword(req as never, "a@b.gh", "anything")).rejects.toThrow(NO_PASSWORD_MESSAGE)
  })

  it("an unattached password login with the same email doesn't count as the account's", async () => {
    const { req } = makeReq({
      session: GOOGLE_SESSION,
      auth: { success: false },
      passwordRows: [{ id: "p1", auth_identity_id: "authid_orphan", auth_identity: { app_metadata: {} } }],
    })
    await expect(verifyPassword(req as never, "a@b.gh", "x")).rejects.toThrow(NO_PASSWORD_MESSAGE)
  })
})
