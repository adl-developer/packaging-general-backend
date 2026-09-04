import { cancelFeeDecision, formatFee } from "../yango-booking"

describe("cancelFeeDecision — the acknowledgement is bound to the amount", () => {
  it("free cancels proceed with nothing to acknowledge", () => {
    expect(cancelFeeDecision({ cancel_state: "free" }, null)).toEqual({
      kind: "proceed",
      state: "free",
      fee: null,
    })
    // …even when a stale acknowledgement rides along
    expect(
      cancelFeeDecision(
        { cancel_state: "free" },
        { amount: "5.00", currency: "GHS" }
      ).kind
    ).toBe("proceed")
  })

  it("a courier that already has the items is support-only", () => {
    expect(
      cancelFeeDecision(
        { cancel_state: "unavailable", price: "40.80", currency: "GHS" },
        { amount: "40.80", currency: "GHS" }
      )
    ).toEqual({ kind: "unavailable" })
  })

  it("a paid cancel with no acknowledgement asks for one, with the fee", () => {
    expect(
      cancelFeeDecision(
        { cancel_state: "paid", price: "12.5000", currency: "GHS" },
        undefined
      )
    ).toEqual({
      kind: "acknowledge",
      fee: { amount: "12.5000", currency: "GHS" },
      changed: false,
    })
  })

  it("proceeds when the acknowledged amount covers today's fee", () => {
    const d = cancelFeeDecision(
      { cancel_state: "paid", price: "12.50", currency: "GHS" },
      { amount: "12.5000", currency: "ghs" } // formatting/case differences are not a change
    )
    expect(d).toEqual({
      kind: "proceed",
      state: "paid",
      fee: { amount: "12.50", currency: "GHS" },
    })
  })

  it("also proceeds when the fee DROPPED since the prompt", () => {
    expect(
      cancelFeeDecision(
        { cancel_state: "paid", price: "10.00", currency: "GHS" },
        { amount: "12.50", currency: "GHS" }
      ).kind
    ).toBe("proceed")
  })

  it("re-asks (flagged as changed) when the fee GREW since the prompt", () => {
    expect(
      cancelFeeDecision(
        { cancel_state: "paid", price: "20.00", currency: "GHS" },
        { amount: "12.50", currency: "GHS" }
      )
    ).toEqual({
      kind: "acknowledge",
      fee: { amount: "20.00", currency: "GHS" },
      changed: true,
    })
  })

  it("re-asks on a currency mismatch even if the number is larger", () => {
    expect(
      cancelFeeDecision(
        { cancel_state: "paid", price: "5.00", currency: "USD" },
        { amount: "500.00", currency: "GHS" }
      ).kind
    ).toBe("acknowledge")
  })

  it("an unknown current fee is bindable only by an explicit null acknowledgement", () => {
    const info = { cancel_state: "paid" as const, currency: "GHS" }
    expect(cancelFeeDecision(info, { amount: "99.00", currency: "GHS" }).kind).toBe(
      "acknowledge"
    )
    expect(cancelFeeDecision(info, { amount: null, currency: "GHS" }).kind).toBe(
      "proceed"
    )
    // and a known fee is NOT covered by a null acknowledgement
    expect(
      cancelFeeDecision(
        { cancel_state: "paid", price: "1.00", currency: "GHS" },
        { amount: null, currency: "GHS" }
      ).kind
    ).toBe("acknowledge")
  })

  it("defaults a missing currency to GHS", () => {
    expect(
      cancelFeeDecision({ cancel_state: "paid", price: "3.00" }, null)
    ).toEqual({
      kind: "acknowledge",
      fee: { amount: "3.00", currency: "GHS" },
      changed: false,
    })
  })
})

describe("formatFee", () => {
  it("writes money for people", () => {
    expect(formatFee({ amount: "40.8000", currency: "GHS" })).toBe("GHS 40.80")
    expect(formatFee({ amount: null, currency: "GHS" })).toBe("an unknown amount")
    expect(formatFee(null)).toBe("an unknown amount")
    expect(formatFee({ amount: "n/a", currency: "GHS" })).toBe("n/a GHS")
  })
})
