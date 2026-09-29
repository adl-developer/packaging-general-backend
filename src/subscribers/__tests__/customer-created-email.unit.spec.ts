/**
 * customer.created → a Google sign-up (created already verified) gets the
 * welcome email; every other registered account gets the verification link.
 */
const issueVerificationEmail = jest.fn()
jest.mock("../../utils/email-verification", () => ({
  issueVerificationEmail: (...a: unknown[]) => issueVerificationEmail(...a),
}))

import handler from "../customer-created-email"

function makeContainer(customer: Record<string, unknown> | null) {
  const emailSvc = { sendAccountWelcome: jest.fn().mockResolvedValue(undefined) }
  const container = {
    resolve: (key: string) => {
      if (key === "logger") return { warn: jest.fn() }
      if (key === "query") {
        return { graph: jest.fn().mockResolvedValue({ data: customer ? [customer] : [] }) }
      }
      if (key === "email") return emailSvc
      throw new Error(`unexpected resolve(${key})`)
    },
  }
  return { container, emailSvc }
}

const run = (container: unknown) =>
  handler({ event: { data: { id: "cus_1" } }, container } as never)

beforeEach(() => jest.clearAllMocks())

describe("customer-created-email", () => {
  it("welcomes a Google sign-up instead of asking it to verify", async () => {
    const { container, emailSvc } = makeContainer({
      id: "cus_1",
      email: "ama@shop.gh",
      first_name: "Ama",
      has_account: true,
      metadata: { email_verified: true, signup_method: "google" },
    })
    await run(container)
    expect(emailSvc.sendAccountWelcome).toHaveBeenCalledWith(
      "ama@shop.gh",
      "Ama",
      expect.stringMatching(/^https?:\/\//)
    )
    expect(issueVerificationEmail).not.toHaveBeenCalled()
  })

  it("still sends the verification link to a password sign-up", async () => {
    const { container, emailSvc } = makeContainer({
      id: "cus_1",
      email: "ama@shop.gh",
      first_name: "Ama",
      has_account: true,
      metadata: { storefront_url: "https://www.packaginggeneral.com" },
    })
    await run(container)
    expect(issueVerificationEmail).toHaveBeenCalledTimes(1)
    expect(emailSvc.sendAccountWelcome).not.toHaveBeenCalled()
  })

  it("ignores guest checkout customers", async () => {
    const { container, emailSvc } = makeContainer({
      id: "cus_1",
      email: "ama@shop.gh",
      has_account: false,
      metadata: { email_verified: true },
    })
    await run(container)
    expect(issueVerificationEmail).not.toHaveBeenCalled()
    expect(emailSvc.sendAccountWelcome).not.toHaveBeenCalled()
  })
})
