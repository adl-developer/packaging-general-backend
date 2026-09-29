/**
 * POST /store/auth/google/complete — existing / link / create / refuse, plus
 * detaching a Google login whose customer was deleted.
 */
const findRegisteredCustomer = jest.fn()
const linkGuestOrders = jest.fn()
jest.mock("../../../../../../utils/email-verification", () => ({
  findRegisteredCustomer: (...a: unknown[]) => findRegisteredCustomer(...a),
  linkGuestOrders: (...a: unknown[]) => linkGuestOrders(...a),
}))

const workflowRun = jest.fn()
jest.mock("@medusajs/medusa/core-flows", () => ({
  createCustomerAccountWorkflow: () => ({ run: (...a: unknown[]) => workflowRun(...a) }),
}))

import { Modules } from "@medusajs/framework/utils"
import { POST } from "../route"

const googleIdentity = (app: Record<string, unknown> = {}) => ({
  id: "authid_g",
  app_metadata: app,
  provider_identities: [
    {
      provider: "google",
      user_metadata: { email: "Ama@Shop.gh", given_name: "Ama", family_name: "Mensah" },
    },
  ],
})

function makeCtx(opts: {
  identity: unknown
  liveCustomers?: Record<string, Record<string, unknown> | null>
}) {
  const authModule = {
    retrieveAuthIdentity: jest.fn().mockResolvedValue(opts.identity),
    updateAuthIdentities: jest.fn().mockResolvedValue({}),
  }
  const customerModule = { updateCustomers: jest.fn().mockResolvedValue({}) }
  const live = opts.liveCustomers ?? {}
  const query = {
    graph: jest.fn(async ({ filters }: { filters: { id: string } }) => ({
      data: filters.id in live ? [{ id: filters.id, metadata: live[filters.id] }] : [],
    })),
  }
  const req = {
    headers: { "x-storefront-url": "https://www.packaginggeneral.com" },
    auth_context: { actor_id: "", auth_identity_id: "authid_g" },
    scope: {
      resolve: (key: string) => {
        if (key === Modules.AUTH) return authModule
        if (key === Modules.CUSTOMER) return customerModule
        if (key === "query") return query
        throw new Error(`unexpected resolve(${key})`)
      },
    },
  }
  const res = { status: jest.fn(), json: jest.fn() }
  res.status.mockReturnValue(res)
  return { req, res, authModule, customerModule }
}

beforeEach(() => {
  jest.clearAllMocks()
  findRegisteredCustomer.mockResolvedValue(null)
  workflowRun.mockResolvedValue({ result: { id: "cus_new" } })
  linkGuestOrders.mockResolvedValue(0)
})

describe("POST /store/auth/google/complete", () => {
  it("answers existing for an already-attached, live customer", async () => {
    const { req, res, authModule } = makeCtx({
      identity: googleIdentity({ customer_id: "cus_1" }),
      liveCustomers: { cus_1: { email_verified: true } },
    })
    await POST(req as never, res as never)
    expect(res.json).toHaveBeenCalledWith({ status: "existing" })
    expect(authModule.updateAuthIdentities).not.toHaveBeenCalled()
    expect(workflowRun).not.toHaveBeenCalled()
  })

  it("creates a verified account with the Google name and adopts guest orders", async () => {
    const { req, res } = makeCtx({ identity: googleIdentity() })
    await POST(req as never, res as never)
    expect(findRegisteredCustomer).toHaveBeenCalledWith(req.scope, "ama@shop.gh")
    expect(workflowRun).toHaveBeenCalledWith({
      input: {
        authIdentityId: "authid_g",
        customerData: {
          email: "ama@shop.gh",
          first_name: "Ama",
          last_name: "Mensah",
          metadata: expect.objectContaining({
            email_verified: true,
            signup_method: "google",
            google_auth_identity_id: "authid_g",
          }),
        },
      },
    })
    expect(linkGuestOrders).toHaveBeenCalledWith(req.scope, { id: "cus_new", email: "ama@shop.gh" })
    expect(res.json).toHaveBeenCalledWith({ status: "created" })
  })

  it("links to a verified password account", async () => {
    findRegisteredCustomer.mockResolvedValue({
      id: "cus_1",
      email: "ama@shop.gh",
      metadata: { email_verified: true, storefront_url: "https://x" },
    })
    const { req, res, authModule, customerModule } = makeCtx({ identity: googleIdentity() })
    await POST(req as never, res as never)
    expect(authModule.updateAuthIdentities).toHaveBeenCalledWith({
      id: "authid_g",
      app_metadata: { customer_id: "cus_1" },
    })
    // Recorded (existing metadata kept) so account deletion removes it too.
    expect(customerModule.updateCustomers).toHaveBeenCalledWith("cus_1", {
      metadata: {
        email_verified: true,
        storefront_url: "https://x",
        google_auth_identity_id: "authid_g",
      },
    })
    expect(workflowRun).not.toHaveBeenCalled()
    expect(res.json).toHaveBeenCalledWith({ status: "linked" })
  })

  it("refuses to link an account whose email was never confirmed", async () => {
    findRegisteredCustomer.mockResolvedValue({ id: "cus_1", email: "ama@shop.gh", metadata: { email_verified: false } })
    const { req, res, authModule } = makeCtx({ identity: googleIdentity() })
    await POST(req as never, res as never)
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: "unverified_account" }))
    expect(authModule.updateAuthIdentities).not.toHaveBeenCalled()
    expect(workflowRun).not.toHaveBeenCalled()
  })

  it("detaches a Google login whose customer was deleted, then signs up afresh", async () => {
    const { req, res, authModule } = makeCtx({
      identity: googleIdentity({ customer_id: "cus_deleted" }),
      liveCustomers: {},
    })
    await POST(req as never, res as never)
    expect(authModule.updateAuthIdentities).toHaveBeenCalledWith({
      id: "authid_g",
      app_metadata: { customer_id: null },
    })
    expect(workflowRun).toHaveBeenCalled()
    expect(res.json).toHaveBeenCalledWith({ status: "created" })
  })

  it("refuses a Google login attached to an account whose email is unconfirmed", async () => {
    const { req, res } = makeCtx({
      identity: googleIdentity({ customer_id: "cus_1" }),
      liveCustomers: { cus_1: { email_verified: false } },
    })
    await POST(req as never, res as never)
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: "unverified_account" }))
  })

  it("rejects a non-Google identity", async () => {
    const { req, res } = makeCtx({
      identity: { id: "authid_e", app_metadata: {}, provider_identities: [{ provider: "emailpass" }] },
    })
    await expect(POST(req as never, res as never)).rejects.toThrow("not a Google sign-in")
  })
})
