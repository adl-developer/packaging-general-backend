/**
 * POST /store/account/set-password — add a password to a Google-only account.
 */
import { Modules } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../../../../../modules/email"
import { POST, RECENT_SIGN_IN_SECONDS, isRecentSignIn } from "../route"

const fakeJwt = (iat: number) =>
  `h.${Buffer.from(JSON.stringify({ iat })).toString("base64url")}.s`
const now = () => Math.floor(Date.now() / 1000)

type Row = { id: string; auth_identity_id: string; auth_identity: { app_metadata: Record<string, unknown> } }

function makeCtx(opts: { rows?: Row[]; iat?: number }) {
  const authModule = {
    listProviderIdentities: jest.fn().mockResolvedValue(opts.rows ?? []),
    register: jest.fn().mockResolvedValue({ success: true, authIdentity: { id: "authid_new" } }),
    updateProvider: jest.fn().mockResolvedValue({ success: true }),
    updateAuthIdentities: jest.fn().mockResolvedValue({}),
  }
  const emailSvc = { sendPasswordChanged: jest.fn().mockResolvedValue({ sent: true }) }
  const query = {
    graph: jest.fn().mockResolvedValue({ data: [{ id: "cus_1", email: "ama@gmail.com", first_name: "Ama" }] }),
  }
  const req = {
    url: "/store/account/set-password",
    protocol: "https",
    headers: { authorization: `Bearer ${fakeJwt(opts.iat ?? now() - 60)}` },
    validatedBody: { password: "new-secret-1" },
    auth_context: { actor_id: "cus_1", auth_identity_id: "authid_google" },
    scope: {
      resolve: (key: string) => {
        if (key === Modules.AUTH) return authModule
        if (key === EMAIL_MODULE) return emailSvc
        if (key === "query") return query
        throw new Error(`unexpected resolve(${key})`)
      },
    },
  }
  const res = { status: jest.fn(), json: jest.fn() }
  res.status.mockReturnValue(res)
  return { req, res, authModule, emailSvc }
}

describe("POST /store/account/set-password", () => {
  it("creates a password login attached to the account and sends the security email", async () => {
    const { req, res, authModule, emailSvc } = makeCtx({})
    await POST(req as never, res as never)
    expect(authModule.register).toHaveBeenCalledWith(
      "emailpass",
      expect.objectContaining({ body: { email: "ama@gmail.com", password: "new-secret-1" } })
    )
    expect(authModule.updateAuthIdentities).toHaveBeenCalledWith({
      id: "authid_new",
      app_metadata: { customer_id: "cus_1" },
    })
    expect(emailSvc.sendPasswordChanged).toHaveBeenCalledWith(expect.objectContaining({ email: "ama@gmail.com" }))
    expect(res.json).toHaveBeenCalledWith({ set: true })
  })

  it("refuses when the account already has a password", async () => {
    const { req, res, authModule } = makeCtx({
      rows: [{ id: "p1", auth_identity_id: "authid_pw", auth_identity: { app_metadata: { customer_id: "cus_1" } } }],
    })
    await expect(POST(req as never, res as never)).rejects.toThrow("already has a password")
    expect(authModule.register).not.toHaveBeenCalled()
  })

  it("requires a recent sign-in", async () => {
    const { req, res, authModule } = makeCtx({ iat: now() - RECENT_SIGN_IN_SECONDS - 60 })
    await POST(req as never, res as never)
    expect(res.status).toHaveBeenCalledWith(403)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: "recent_sign_in_required" }))
    expect(authModule.register).not.toHaveBeenCalled()
  })

  it("takes over an abandoned signup's login, replacing its password", async () => {
    const { req, res, authModule } = makeCtx({
      rows: [{ id: "p1", auth_identity_id: "authid_orphan", auth_identity: { app_metadata: {} } }],
    })
    await POST(req as never, res as never)
    expect(authModule.updateProvider).toHaveBeenCalledWith("emailpass", {
      entity_id: "ama@gmail.com",
      password: "new-secret-1",
    })
    expect(authModule.updateAuthIdentities).toHaveBeenCalledWith({
      id: "authid_orphan",
      app_metadata: { customer_id: "cus_1" },
    })
    expect(authModule.register).not.toHaveBeenCalled()
  })

  it("never touches a staff member's login with the same email", async () => {
    const { req, res, authModule } = makeCtx({
      rows: [{ id: "p1", auth_identity_id: "authid_staff", auth_identity: { app_metadata: { user_id: "user_1" } } }],
    })
    await expect(POST(req as never, res as never)).rejects.toThrow("contact support")
    expect(authModule.updateProvider).not.toHaveBeenCalled()
    expect(authModule.updateAuthIdentities).not.toHaveBeenCalled()
  })
})

describe("isRecentSignIn", () => {
  it("accepts a fresh token and refuses old or unreadable ones", () => {
    const t = 1_800_000_000
    expect(isRecentSignIn(`Bearer ${fakeJwt(t - 60)}`, t)).toBe(true)
    expect(isRecentSignIn(`Bearer ${fakeJwt(t - RECENT_SIGN_IN_SECONDS - 1)}`, t)).toBe(false)
    expect(isRecentSignIn("Bearer garbage", t)).toBe(false)
    expect(isRecentSignIn(undefined, t)).toBe(false)
  })
})
