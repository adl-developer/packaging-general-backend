import {
  TEST_PAYMENT_HEADER,
  isPaymentProviderAllowed,
  rejectUnlistedPaymentOnComplete,
  rejectUnlistedPaymentSession,
} from "../payment-provider-guard"

const SECRET = "s".repeat(32)

function run(
  middleware: typeof rejectUnlistedPaymentSession,
  opts: {
    body?: unknown
    header?: string
    sessions?: { provider_id: string; status?: string }[]
    graphError?: boolean
  } = {}
) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  const graph = opts.graphError
    ? jest.fn().mockRejectedValue(new Error("db down"))
    : jest.fn().mockResolvedValue({
        data: [{ id: "cart_1", payment_collection: { payment_sessions: opts.sessions ?? [] } }],
      })
  const req = {
    body: opts.body ?? {},
    params: { id: "cart_1" },
    headers: opts.header ? { [TEST_PAYMENT_HEADER]: opts.header } : {},
    scope: { resolve: () => ({ graph }) },
  }
  return Promise.resolve(middleware(req as any, res as any, next)).then(() => ({ res, next }))
}

describe("isPaymentProviderAllowed", () => {
  it("allows Paystack", () => {
    expect(isPaymentProviderAllowed("pp_paystack", undefined, undefined)).toBe(true)
  })

  it("refuses the no-payment provider when no test secret is configured", () => {
    expect(isPaymentProviderAllowed("pp_system_default", SECRET, undefined)).toBe(false)
    expect(isPaymentProviderAllowed("pp_system_default", "", "")).toBe(false)
  })

  it("refuses a short configured secret even when it matches", () => {
    expect(isPaymentProviderAllowed("pp_system_default", "short", "short")).toBe(false)
  })

  it("allows the no-payment provider only with the matching secret", () => {
    expect(isPaymentProviderAllowed("pp_system_default", SECRET, SECRET)).toBe(true)
    expect(isPaymentProviderAllowed("pp_system_default", "x".repeat(32), SECRET)).toBe(false)
    expect(isPaymentProviderAllowed("pp_system_default", undefined, SECRET)).toBe(false)
  })

  it("never lets the secret unlock any other provider", () => {
    expect(isPaymentProviderAllowed("pp_stripe_stripe", SECRET, SECRET)).toBe(false)
    expect(isPaymentProviderAllowed(undefined, SECRET, SECRET)).toBe(false)
  })
})

describe("payment-session route guard", () => {
  const saved = process.env.PG_TEST_PAYMENT_SECRET
  afterEach(() => {
    if (saved === undefined) delete process.env.PG_TEST_PAYMENT_SECRET
    else process.env.PG_TEST_PAYMENT_SECRET = saved
  })

  it("passes a Paystack session through", async () => {
    const { res, next } = await run(rejectUnlistedPaymentSession, { body: { provider_id: "pp_paystack" } })
    expect(next).toHaveBeenCalled()
    expect(res.status).not.toHaveBeenCalled()
  })

  it("refuses a no-payment session (the unpaid-order hole)", async () => {
    delete process.env.PG_TEST_PAYMENT_SECRET
    const { res, next } = await run(rejectUnlistedPaymentSession, { body: { provider_id: "pp_system_default" } })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
  })

  it("lets a test session through only with the configured secret header", async () => {
    process.env.PG_TEST_PAYMENT_SECRET = SECRET
    const ok = await run(rejectUnlistedPaymentSession, { body: { provider_id: "pp_system_default" }, header: SECRET })
    expect(ok.next).toHaveBeenCalled()
    const bad = await run(rejectUnlistedPaymentSession, { body: { provider_id: "pp_system_default" }, header: "nope" })
    expect(bad.res.status).toHaveBeenCalledWith(400)
  })
})

describe("cart-complete backstop", () => {
  beforeEach(() => delete process.env.PG_TEST_PAYMENT_SECRET)

  it("completes a Paystack cart", async () => {
    const { next } = await run(rejectUnlistedPaymentOnComplete, { sessions: [{ provider_id: "pp_paystack" }] })
    expect(next).toHaveBeenCalled()
  })

  it("refuses a cart holding a no-payment session made before the guard", async () => {
    const { res, next } = await run(rejectUnlistedPaymentOnComplete, {
      sessions: [{ provider_id: "pp_system_default" }],
    })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
  })

  it("fails OPEN on a lookup error - a paid Paystack customer must still complete", async () => {
    const { next } = await run(rejectUnlistedPaymentOnComplete, { graphError: true })
    expect(next).toHaveBeenCalled()
  })
})
