/**
 * POST /store/account/email — a changed email is unproven, so the account
 * goes back to unverified and the NEW address gets a confirmation link
 * (security review 2026-09-29: otherwise a verified account could be moved
 * onto someone else's email and their Google sign-in would link into it).
 */
const getAuthedCustomer = jest.fn()
const verifyPassword = jest.fn()
jest.mock("../../helpers", () => ({
  getAuthedCustomer: (...a: unknown[]) => getAuthedCustomer(...a),
  verifyPassword: (...a: unknown[]) => verifyPassword(...a),
  customerPasswordIdentity: jest.fn().mockResolvedValue({
    id: "prov_1",
    auth_identity_id: "authid_1",
    app_metadata: { customer_id: "cus_1" },
  }),
}))

const issueVerificationEmail = jest.fn()
jest.mock("../../../../../utils/email-verification", () => ({
  issueVerificationEmail: (...a: unknown[]) => issueVerificationEmail(...a),
}))

import { Modules } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../../../../../modules/email"
import { POST } from "../route"

function makeCtx() {
  const authModule = {
    listProviderIdentities: jest.fn(async (f: { entity_id?: string; auth_identity_id?: string }) =>
      f.auth_identity_id ? [{ id: "prov_1" }] : []
    ),
    updateProviderIdentities: jest.fn().mockResolvedValue({}),
  }
  const customerModule = { updateCustomers: jest.fn().mockResolvedValue({}) }
  const emailSvc = { sendEmailChanged: jest.fn().mockResolvedValue({ sent: true }) }
  const query = {
    graph: jest.fn(async ({ filters }: { filters: Record<string, unknown> }) =>
      filters.id
        ? { data: [{ id: "cus_1", metadata: { email_verified: true, storefront_url: "https://x" } }] }
        : { data: [] }
    ),
  }
  const req = {
    validatedBody: { new_email: " New@Mail.gh ", password: "secret-1" },
    headers: {},
    auth_context: { actor_id: "cus_1", auth_identity_id: "authid_1" },
    scope: {
      resolve: (key: string) => {
        if (key === Modules.AUTH) return authModule
        if (key === Modules.CUSTOMER) return customerModule
        if (key === EMAIL_MODULE) return emailSvc
        if (key === "query") return query
        throw new Error(`unexpected resolve(${key})`)
      },
    },
  }
  const res = { json: jest.fn() }
  return { req, res, customerModule }
}

beforeEach(() => {
  jest.clearAllMocks()
  getAuthedCustomer.mockResolvedValue({ id: "cus_1", email: "old@mail.gh", first_name: "Ama" })
  verifyPassword.mockResolvedValue(undefined)
  issueVerificationEmail.mockResolvedValue(undefined)
})

describe("POST /store/account/email", () => {
  it("changes the email, then re-verifies the NEW address", async () => {
    const { req, res, customerModule } = makeCtx()
    await POST(req as never, res as never)

    expect(customerModule.updateCustomers).toHaveBeenCalledWith("cus_1", { email: "new@mail.gh" })
    expect(issueVerificationEmail).toHaveBeenCalledWith(
      req.scope,
      {
        id: "cus_1",
        email: "new@mail.gh",
        first_name: "Ama",
        metadata: { email_verified: true, storefront_url: "https://x" },
      },
      expect.any(String)
    )
    // Only after the change is saved.
    expect(customerModule.updateCustomers.mock.invocationCallOrder[0]).toBeLessThan(
      issueVerificationEmail.mock.invocationCallOrder[0]
    )
    expect(res.json).toHaveBeenCalledWith({ email: "new@mail.gh" })
  })

  it("never re-verifies when the password check fails", async () => {
    verifyPassword.mockRejectedValue(new Error("Incorrect password."))
    const { req, res } = makeCtx()
    await expect(POST(req as never, res as never)).rejects.toThrow("Incorrect password.")
    expect(issueVerificationEmail).not.toHaveBeenCalled()
  })
})
