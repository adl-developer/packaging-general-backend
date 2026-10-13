import { MedusaError } from "@medusajs/framework/utils"
import { shouldReportToSentry } from "../sentry-filter"

describe("shouldReportToSentry", () => {
  it("skips routine client refusals", () => {
    const cases: [MedusaError, string][] = [
      [new MedusaError(MedusaError.Types.UNAUTHORIZED, "Invalid email or password"), "/auth/customer/emailpass"],
      [new MedusaError(MedusaError.Types.NOT_FOUND, "Cart with id 'cart_1' not found"), "/store/carts/cart_1"],
      [new MedusaError(MedusaError.Types.NOT_ALLOWED, "A valid publishable key is required"), "/store/products"],
      [new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid request: Unrecognized fields"), "/admin/promotions"],
      [new MedusaError(MedusaError.Types.DUPLICATE_ERROR, "campaign_identifier: BLT30, already exists."), "/admin/promotions"],
    ]
    for (const [err, path] of cases) expect(shouldReportToSentry(err, path)).toBe(false)
  })

  it("skips any error carrying a 4xx status", () => {
    expect(shouldReportToSentry(Object.assign(new Error("nope"), { status: 404 }), "/x")).toBe(false)
    expect(shouldReportToSentry(Object.assign(new Error("slow down"), { statusCode: 429 }), "/x")).toBe(false)
  })

  it("still reports crashes and server-side failures", () => {
    expect(shouldReportToSentry(new Error("Cannot read properties of undefined"), "/store/carts/c")).toBe(true)
    expect(
      shouldReportToSentry(new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "boom"), "/admin/orders")
    ).toBe(true)
    expect(shouldReportToSentry(new MedusaError(MedusaError.Types.DB_ERROR, "deadlock"), "/x")).toBe(true)
    expect(shouldReportToSentry(Object.assign(new Error("bad gateway"), { status: 502 }), "/x")).toBe(true)
  })

  it("reports even client refusals on the money path", () => {
    const refused = new MedusaError(MedusaError.Types.INVALID_DATA, "Cart cart_1 is already completed.")
    expect(shouldReportToSentry(refused, "/store/carts/cart_1/complete")).toBe(true)
    expect(shouldReportToSentry(refused, "/store/payment-collections/pay_1/payment-sessions")).toBe(true)
    expect(shouldReportToSentry(refused, "/hooks/payment/paystack_paystack?x=1")).toBe(true)
    expect(shouldReportToSentry(refused, "/store/carts/cart_1/line-items")).toBe(false)
  })
})
