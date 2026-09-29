import {
  rejectServerOnlyCustomerMetadata,
  serverOnlyKeysIn,
} from "../protect-customer-metadata"

describe("serverOnlyKeysIn", () => {
  it("finds every server-only key", () => {
    expect(
      serverOnlyKeysIn({
        metadata: { email_verified: true, email_verification: {}, signup_method: "google" },
      })
    ).toEqual(["email_verified", "email_verification", "signup_method"])
  })

  it("flags the key even when its value is false or null", () => {
    expect(serverOnlyKeysIn({ metadata: { email_verified: false } })).toEqual(["email_verified"])
    expect(serverOnlyKeysIn({ metadata: { email_verified: null } })).toEqual(["email_verified"])
  })

  it("lets the storefront's own sign-up metadata through", () => {
    expect(serverOnlyKeysIn({ metadata: { storefront_url: "https://www.packaginggeneral.com" } })).toEqual([])
    expect(serverOnlyKeysIn({ company_name: "Acme" })).toEqual([])
    expect(serverOnlyKeysIn(undefined)).toEqual([])
    expect(serverOnlyKeysIn({ metadata: null })).toEqual([])
  })
})

describe("rejectServerOnlyCustomerMetadata", () => {
  const run = (body: unknown) => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
    const next = jest.fn()
    rejectServerOnlyCustomerMetadata({ body } as never, res as never, next)
    return { res, next }
  }

  it("refuses a self-verification attempt with 400", () => {
    const { res, next } = run({ metadata: { email_verified: true } })
    expect(res.status).toHaveBeenCalledWith(400)
    expect(next).not.toHaveBeenCalled()
  })

  it("passes a normal request on", () => {
    const { res, next } = run({ first_name: "Ama", metadata: { storefront_url: "x" } })
    expect(next).toHaveBeenCalled()
    expect(res.status).not.toHaveBeenCalled()
  })
})
