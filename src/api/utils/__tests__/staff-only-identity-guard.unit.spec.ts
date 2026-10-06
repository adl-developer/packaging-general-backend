import { Modules } from "@medusajs/framework/utils"
import { rejectNonPasswordSignup } from "../auth-provider-guards"
import {
  isStaffOnlyMetadata,
  rejectStaffOnlyCustomerLogin,
  swallowStaffOnlyCustomerReset,
} from "../staff-only-identity-guard"

/**
 * Admin emails are admin-only (2026-10-06): the shared emailpass identity of a
 * staff member must not sign in to, reset through, or sign up on the
 * storefront, and the refusals must look like any unknown email.
 */

const STAFF = "stephen@example.com"
const CUSTOMER = "ama@example.com"
const BOTH = "both@example.com"
const IDENTITIES: Record<string, Record<string, unknown>> = {
  [STAFF]: { user_id: "user_1" },
  [CUSTOMER]: { customer_id: "cus_1" },
  [BOTH]: { user_id: "user_2", customer_id: "cus_2" },
}

const makeRes = () => {
  const res = { status: jest.fn(), json: jest.fn(), sendStatus: jest.fn() }
  res.status.mockReturnValue(res)
  return res
}

function makeReq(body: Record<string, unknown>, lookupFails = false) {
  const authModule = {
    listProviderIdentities: jest.fn(
      async (filter: { entity_id: string; provider: string }) => {
        if (lookupFails) throw new Error("db down")
        const meta =
          filter.provider === "emailpass" ? IDENTITIES[filter.entity_id] : undefined
        return meta ? [{ auth_identity: { app_metadata: meta } }] : []
      }
    ),
    authenticate: jest.fn().mockResolvedValue({ success: true }),
  }
  const req = {
    body,
    url: "/auth/customer/emailpass",
    headers: {},
    query: {},
    protocol: "https",
    scope: { resolve: (k: string) => (k === Modules.AUTH ? authModule : null) },
  }
  return { req, authModule }
}

describe("isStaffOnlyMetadata", () => {
  it("is true only for a staff login with no customer", () => {
    expect(isStaffOnlyMetadata({ user_id: "u" })).toBe(true)
    expect(isStaffOnlyMetadata({ user_id: "u", customer_id: "c" })).toBe(false)
    expect(isStaffOnlyMetadata({ customer_id: "c" })).toBe(false)
    expect(isStaffOnlyMetadata({})).toBe(false)
    expect(isStaffOnlyMetadata(null)).toBe(false)
  })
})

describe("rejectStaffOnlyCustomerLogin (POST /auth/customer/emailpass)", () => {
  it("answers an admin email exactly like a wrong password, after a real password check", async () => {
    const { req, authModule } = makeReq({ email: STAFF, password: "right-admin-password" })
    const res = makeRes()
    const next = jest.fn()
    await rejectStaffOnlyCustomerLogin(req as never, res as never, next)
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(401)
    expect(res.json).toHaveBeenCalledWith({
      type: "unauthorized",
      message: "Invalid email or password",
    })
    // Timing: the refusal still pays for the hash comparison.
    expect(authModule.authenticate).toHaveBeenCalledWith(
      "emailpass",
      expect.objectContaining({ body: req.body, actor_type: "customer" })
    )
  })

  it("lets customers, linked-both logins and unknown emails through to Medusa", async () => {
    for (const email of [CUSTOMER, BOTH, "nobody@example.com"]) {
      const { req } = makeReq({ email, password: "x" })
      const res = makeRes()
      const next = jest.fn()
      await rejectStaffOnlyCustomerLogin(req as never, res as never, next)
      expect(next).toHaveBeenCalled()
      expect(res.status).not.toHaveBeenCalled()
    }
  })

  it("fails open when the lookup errors (the storefront refuses actor-less tokens itself)", async () => {
    const { req } = makeReq({ email: STAFF, password: "x" }, true)
    const next = jest.fn()
    await rejectStaffOnlyCustomerLogin(req as never, makeRes() as never, next)
    expect(next).toHaveBeenCalled()
  })
})

describe("swallowStaffOnlyCustomerReset (POST /auth/customer/emailpass/reset-password)", () => {
  it("gives an admin email Medusa's usual bare 201 and generates nothing", async () => {
    const { req } = makeReq({ identifier: STAFF })
    const res = makeRes()
    const next = jest.fn()
    await swallowStaffOnlyCustomerReset(req as never, res as never, next)
    expect(next).not.toHaveBeenCalled()
    expect(res.sendStatus).toHaveBeenCalledWith(201)
  })

  it("lets customer resets through", async () => {
    const { req } = makeReq({ identifier: CUSTOMER })
    const next = jest.fn()
    await swallowStaffOnlyCustomerReset(req as never, makeRes() as never, next)
    expect(next).toHaveBeenCalled()
  })
})

describe("rejectNonPasswordSignup refuses a staff login creating a customer", () => {
  const run = async (app_metadata: Record<string, unknown>) => {
    const authModule = {
      retrieveAuthIdentity: jest.fn(async () => ({
        id: "authid_1",
        app_metadata,
        provider_identities: [{ provider: "emailpass" }],
      })),
    }
    const req = {
      auth_context: { auth_identity_id: "authid_1" },
      scope: { resolve: (k: string) => (k === Modules.AUTH ? authModule : null) },
    }
    const res = makeRes()
    const next = jest.fn()
    await rejectNonPasswordSignup(req as never, res as never, next)
    return { res, next }
  }

  it("refuses a staff-only identity", async () => {
    const { res, next } = await run({ user_id: "user_1" })
    expect(res.status).toHaveBeenCalledWith(403)
    expect(next).not.toHaveBeenCalled()
  })

  it("still allows a brand-new password identity", async () => {
    const { next } = await run({})
    expect(next).toHaveBeenCalled()
  })
})
