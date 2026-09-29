/**
 * POST /store/account/password — verify the current password, rewrite the
 * emailpass hash, invalidate every OTHER session, mint a fresh token for the
 * caller, send the security notice. Collaborators mocked at module boundary.
 */
const getAuthedCustomer = jest.fn()
const verifyPassword = jest.fn()
jest.mock("../../helpers", () => ({
  getAuthedCustomer: (...a: unknown[]) => getAuthedCustomer(...a),
  verifyPassword: (...a: unknown[]) => verifyPassword(...a),
}))

const markPasswordChanged = jest.fn()
jest.mock("../../../../utils/token-denylist", () => ({
  markPasswordChanged: (...a: unknown[]) => markPasswordChanged(...a),
  customerMarkerKey: (id: string) => `customer:${id}`,
}))

const mintCustomerLoginToken = jest.fn()
jest.mock("../../../../../utils/email-verification", () => ({
  mintCustomerLoginToken: (...a: unknown[]) => mintCustomerLoginToken(...a),
}))

import { Modules } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../../../../../modules/email"
import { POST } from "../route"

const CUSTOMER = { id: "cus_1", email: "ama@example.com", first_name: "Ama" }

function makeCtx(body: { current_password: string; new_password: string }) {
  const authModule = { updateProvider: jest.fn().mockResolvedValue({ success: true }) }
  const emailSvc = { sendPasswordChanged: jest.fn().mockResolvedValue({ sent: true }) }
  const req = {
    validatedBody: body,
    auth_context: { actor_id: "cus_1", auth_identity_id: "authid_1" },
    scope: {
      resolve: jest.fn((key: string) => {
        if (key === Modules.AUTH) return authModule
        if (key === EMAIL_MODULE) return emailSvc
        throw new Error(`unexpected resolve: ${key}`)
      }),
    },
  }
  const res = { status: jest.fn(), json: jest.fn() }
  res.status.mockReturnValue(res)
  return { req, res, authModule, emailSvc }
}

beforeEach(() => {
  jest.clearAllMocks()
  getAuthedCustomer.mockResolvedValue(CUSTOMER)
  verifyPassword.mockResolvedValue(undefined)
  markPasswordChanged.mockResolvedValue(undefined)
  mintCustomerLoginToken.mockResolvedValue("fresh.jwt.token")
})

describe("POST /store/account/password", () => {
  it("verifies the current password, rewrites the hash, signs out other sessions and returns a fresh token", async () => {
    const { req, res, authModule, emailSvc } = makeCtx({
      current_password: "old-secret-1",
      new_password: "new-secret-22",
    })

    await POST(req as never, res as never)

    expect(verifyPassword).toHaveBeenCalledWith(req, "ama@example.com", "old-secret-1")
    expect(authModule.updateProvider).toHaveBeenCalledWith("emailpass", {
      entity_id: "ama@example.com",
      password: "new-secret-22",
    })
    // Verification must precede the write.
    expect(verifyPassword.mock.invocationCallOrder[0]).toBeLessThan(
      authModule.updateProvider.mock.invocationCallOrder[0],
    )
    expect(markPasswordChanged).toHaveBeenCalledWith("authid_1")
    // …and the whole account, so a linked Google login's sessions end too.
    expect(markPasswordChanged).toHaveBeenCalledWith("customer:cus_1")
    expect(markPasswordChanged.mock.invocationCallOrder[1]).toBeLessThan(
      mintCustomerLoginToken.mock.invocationCallOrder[0],
    )
    // The marker goes down BEFORE the fresh token is minted, so the new
    // token's iat can never be older than the change.
    expect(markPasswordChanged.mock.invocationCallOrder[0]).toBeLessThan(
      mintCustomerLoginToken.mock.invocationCallOrder[0],
    )
    expect(mintCustomerLoginToken).toHaveBeenCalledWith(req.scope, CUSTOMER)
    expect(emailSvc.sendPasswordChanged).toHaveBeenCalledWith({
      email: "ama@example.com",
      firstName: "Ama",
      // No x-storefront-url header on this request → the primary storefront.
      site_url: expect.stringMatching(/^https?:\/\//),
    })
    expect(res.json).toHaveBeenCalledWith({ changed: true, token: "fresh.jwt.token" })
  })

  it("refuses a new password identical to the current one without touching the hash", async () => {
    const { req, res, authModule } = makeCtx({
      current_password: "same-secret-1",
      new_password: "same-secret-1",
    })

    await expect(POST(req as never, res as never)).rejects.toMatchObject({
      type: "invalid_data",
    })
    expect(authModule.updateProvider).not.toHaveBeenCalled()
    expect(markPasswordChanged).not.toHaveBeenCalled()
  })

  it("propagates a wrong current password and changes nothing", async () => {
    verifyPassword.mockRejectedValue(Object.assign(new Error("Incorrect password."), { type: "unauthorized" }))
    const { req, res, authModule, emailSvc } = makeCtx({
      current_password: "wrong",
      new_password: "new-secret-22",
    })

    await expect(POST(req as never, res as never)).rejects.toThrow("Incorrect password.")
    expect(authModule.updateProvider).not.toHaveBeenCalled()
    expect(markPasswordChanged).not.toHaveBeenCalled()
    expect(emailSvc.sendPasswordChanged).not.toHaveBeenCalled()
  })

  it("fails loudly when the provider refuses the update and leaves sessions alone", async () => {
    const { req, res, authModule } = makeCtx({
      current_password: "old-secret-1",
      new_password: "new-secret-22",
    })
    authModule.updateProvider.mockResolvedValue({ success: false, error: "nope" })

    await expect(POST(req as never, res as never)).rejects.toThrow()
    expect(markPasswordChanged).not.toHaveBeenCalled()
    expect(res.json).not.toHaveBeenCalled()
  })

  it("still reports the change when no fresh token could be minted", async () => {
    mintCustomerLoginToken.mockResolvedValue(null)
    const { req, res } = makeCtx({
      current_password: "old-secret-1",
      new_password: "new-secret-22",
    })

    await POST(req as never, res as never)

    expect(res.json).toHaveBeenCalledWith({ changed: true, token: null })
  })
})
