import { Modules } from "@medusajs/framework/utils"
import {
  rejectNonPasswordSignup,
  rejectStaffNonPasswordProviders,
} from "../auth-provider-guards"

const makeRes = () => {
  const res = { status: jest.fn(), json: jest.fn() }
  res.status.mockReturnValue(res)
  return res
}

describe("rejectNonPasswordSignup (POST /store/customers)", () => {
  const run = async (providers: string[] | null, authIdentityId = "authid_1") => {
    const authModule = {
      retrieveAuthIdentity: jest.fn(async () => {
        if (providers === null) throw new Error("gone")
        return { id: authIdentityId, provider_identities: providers.map((provider) => ({ provider })) }
      }),
    }
    const req = {
      auth_context: authIdentityId ? { auth_identity_id: authIdentityId } : undefined,
      scope: { resolve: (k: string) => (k === Modules.AUTH ? authModule : null) },
    }
    const res = makeRes()
    const next = jest.fn()
    await rejectNonPasswordSignup(req as never, res as never, next)
    return { res, next }
  }

  it("lets a password sign-up through", async () => {
    const { next, res } = await run(["emailpass"])
    expect(next).toHaveBeenCalled()
    expect(res.status).not.toHaveBeenCalled()
  })

  it("refuses a Google token trying to create an account under a chosen email", async () => {
    const { next, res } = await run(["google"])
    expect(res.status).toHaveBeenCalledWith(403)
    expect(next).not.toHaveBeenCalled()
  })

  it("refuses when the identity can't be read", async () => {
    const { next, res } = await run(null)
    expect(res.status).toHaveBeenCalledWith(403)
    expect(next).not.toHaveBeenCalled()
  })

  it("leaves unauthenticated requests to Medusa's own check", async () => {
    const { next } = await run(["google"], "")
    expect(next).toHaveBeenCalled()
  })
})

describe("rejectStaffNonPasswordProviders (/auth/user/*)", () => {
  // Mounted middleware: `path` is relative to the matcher, `originalUrl` is
  // the full URL — the guard must read the latter.
  const run = (url: string) => {
    const res = makeRes()
    const next = jest.fn()
    const path = url.replace(/^\/auth\/user/, "").split("?")[0]
    rejectStaffNonPasswordProviders({ path, originalUrl: url, url: path } as never, res as never, next)
    return { res, next }
  }

  it("allows staff email + password routes", () => {
    for (const p of [
      "/auth/user/emailpass",
      "/auth/user/emailpass/register",
      "/auth/user/emailpass/reset-password",
      "/auth/user/emailpass/update",
    ]) {
      expect(run(p).next).toHaveBeenCalled()
    }
  })

  it("refuses Google for staff on every route, including the GET callback", () => {
    for (const p of ["/auth/user/google", "/auth/user/google/callback", "/auth/user/github/callback", "/auth/user/google/callback?code=x&state=y"]) {
      const { res, next } = run(p)
      expect(res.status).toHaveBeenCalledWith(403)
      expect(next).not.toHaveBeenCalled()
    }
  })
})
