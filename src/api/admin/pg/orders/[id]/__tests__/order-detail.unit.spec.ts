import { isServiceLine, orderWeight, resolveOrderTotal } from "../order-detail"

describe("orderWeight — what the scheduler sees on the Delivery Setup dialog", () => {
  it("sums variant weight × detail quantity across goods lines, in grams", () => {
    const w = orderWeight([
      { detail: { quantity: 25 }, variant: { weight: 500 }, requires_shipping: true },
      { detail: { quantity: 2 }, variant: { weight: 1200 }, requires_shipping: true },
    ])
    expect(w).toEqual({ total_grams: 14_900, units: 27, unweighed_items: 0 })
  })

  it("falls back to the product weight when the variant has none (older catalogue rows)", () => {
    const w = orderWeight([
      { detail: { quantity: 3 }, variant: { weight: null }, product: { weight: 700 }, requires_shipping: true },
    ])
    expect(w).toEqual({ total_grams: 2_100, units: 3, unweighed_items: 1 - 1 })
  })

  it("counts lines with no usable weight instead of guessing, and still counts their units", () => {
    const w = orderWeight([
      { detail: { quantity: 10 }, variant: { weight: 250 }, requires_shipping: true },
      { detail: { quantity: 4 }, variant: null, product: null, requires_shipping: true },
      { detail: { quantity: 1 }, variant: { weight: 0 }, requires_shipping: true },
    ])
    expect(w).toEqual({ total_grams: 2_500, units: 15, unweighed_items: 2 })
  })

  it("ignores the platform-fee service line entirely", () => {
    const w = orderWeight([
      { detail: { quantity: 5 }, variant: { weight: 400 }, requires_shipping: true },
      { detail: { quantity: 1 }, metadata: { pg_platform_fee: true }, requires_shipping: false },
    ])
    expect(w).toEqual({ total_grams: 2_000, units: 5, unweighed_items: 0 })
  })

  it("reports zeros for an order with no lines", () => {
    expect(orderWeight([])).toEqual({ total_grams: 0, units: 0, unweighed_items: 0 })
    expect(orderWeight(null)).toEqual({ total_grams: 0, units: 0, unweighed_items: 0 })
  })
})
import { mapPayment, resolveCustomization } from "../order-detail"

describe("resolveCustomization", () => {
  it("reads labelled options from the joined variant", () => {
    const result = resolveCustomization({
      variant_title: '10" / Brown Kraft',
      variant: {
        options: [
          { option: { title: "Size" }, value: '10"' },
          { option: { title: "Material" }, value: "Brown Kraft" },
        ],
      },
    })
    expect(result.size).toBe('10"')
    expect(result.material).toBe("Brown Kraft")
    expect(result.printing).toBeNull()
    expect(result.fallback).toBeNull()
  })

  it("matches option titles case-insensitively", () => {
    const result = resolveCustomization({
      variant_title: "Small",
      variant: { options: [{ option: { title: "SIZE" }, value: "Small" }] },
    })
    expect(result.size).toBe("Small")
  })

  it("falls back to variant_title when the variant is gone", () => {
    const result = resolveCustomization({
      variant_title: '10" / Brown Kraft',
      variant: null,
    })
    expect(result.size).toBeNull()
    expect(result.material).toBeNull()
    expect(result.printing).toBeNull()
    expect(result.fallback).toBe('10" / Brown Kraft')
  })

  it("falls back when the variant exists but carries no options", () => {
    const result = resolveCustomization({
      variant_title: "Roll",
      variant: { options: [] },
    })
    expect(result.fallback).toBe("Roll")
  })

  it("returns all-null with no variant and no title", () => {
    const result = resolveCustomization({ variant_title: null, variant: null })
    expect(result).toEqual({
      size: null,
      material: null,
      printing: null,
      fallback: null,
    })
  })
})

describe("mapPayment", () => {
  const payment = {
    id: "pay_1",
    amount: 563.7875,
    currency_code: "ghs",
    provider_id: "pp_paystack",
    captured_at: "2026-07-16T01:25:55.882Z",
    canceled_at: null,
    data: {
      paystackTxId: 6361641447,
      paystackTxRef: "3xsbc9106a",
      paystackTxData: {
        domain: "test",
        channel: "mobile_money",
        fees: 1100,
        paid_at: "2026-07-16T01:25:48.000Z",
      },
    },
  }
  const collection = {
    status: "completed",
    authorized_amount: 563.7875,
    captured_amount: 563.7875,
    refunded_amount: 0,
  }

  it("maps the Paystack reference, channel, fee and mode", () => {
    const result = mapPayment(payment, collection)!
    expect(result.reference).toBe("3xsbc9106a")
    expect(result.transaction_id).toBe("6361641447")
    expect(result.channel).toBe("mobile_money")
    // Paystack reports fees in MINOR units; GH¢11.00, not GH¢1100.
    expect(result.fee).toBeCloseTo(11)
    expect(result.mode).toBe("test")
    expect(result.captured).toBeCloseTo(563.7875)
    expect(result.refunded).toBe(0)
  })

  it("reports live mode when the Paystack domain is not test", () => {
    const result = mapPayment(
      { ...payment, data: { ...payment.data, paystackTxData: { domain: "live" } } },
      collection
    )!
    expect(result.mode).toBe("live")
  })

  it("returns null when there is no payment at all", () => {
    expect(mapPayment(null, null)).toBeNull()
  })

  it("never exposes payer PII from the Paystack blob", () => {
    const result = mapPayment(
      {
        ...payment,
        data: {
          ...payment.data,
          metadata: { momo_number: "+233203770957" },
          paystackTxData: { ip_address: "154.161.185.239", domain: "test" },
        },
      },
      collection
    )!
    expect(JSON.stringify(result)).not.toContain("233203770957")
    expect(JSON.stringify(result)).not.toContain("154.161.185.239")
  })
})

describe("isServiceLine — the platform fee is a service charge, not a product", () => {
  it("flags the platform-fee line by its metadata flag", () => {
    expect(isServiceLine({ metadata: { pg_platform_fee: true }, requires_shipping: false })).toBe(true)
  })

  it("flags any non-shippable line even without the flag", () => {
    expect(isServiceLine({ metadata: {}, requires_shipping: false })).toBe(true)
  })

  it("does not flag goods (shippable, no flag) or lines with no data", () => {
    expect(isServiceLine({ metadata: {}, requires_shipping: true })).toBe(false)
    expect(isServiceLine({})).toBe(false)
    expect(isServiceLine({ metadata: null, requires_shipping: null })).toBe(false)
  })
})

describe("resolveOrderTotal — the figure the customer actually paid", () => {
  it("prefers the order summary's current total (Medusa's computed `total` re-taxes tax-inclusive goods)", () => {
    expect(resolveOrderTotal(658.12, { current_order_total: 563.116 })).toBe(563.116)
  })

  it("falls back to the computed total when there is no summary", () => {
    expect(resolveOrderTotal(658.12, null)).toBe(658.12)
    expect(resolveOrderTotal(658.12, {})).toBe(658.12)
  })
})
