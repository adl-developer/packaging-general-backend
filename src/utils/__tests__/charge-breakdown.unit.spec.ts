import { chargeBreakdown, formatRate, splitLevies } from "../charge-breakdown"

const sum = (rows: { key: string; amount: number; negative?: boolean }[]) =>
  Math.round(
    rows
      .filter((r) => r.key !== "total")
      .reduce((s, r) => s + (r.negative ? -r.amount : r.amount), 0) * 100
  ) / 100

describe("chargeBreakdown", () => {
  // The exact cart run through Medusa's decorateCartTotals (2026-09-23):
  // goods 3×100 with a 30 discount, fee 13.50, delivery 57.71, 20% on all.
  const probe = {
    itemSubtotal: 313.5,
    platformFee: 13.5,
    shippingSubtotal: 57.71,
    discountSubtotal: 30,
    total: 409.452,
    deliveryLabel: "Yango Delivery",
    discountLabel: "PGEASTER10",
  }

  it("lays out the ladder before tax with the levies on top", () => {
    const b = chargeBreakdown(probe)
    expect(b.rows.map((r) => [r.label, r.amount])).toEqual([
      ["Subtotal", 300],
      ["Discount (PGEASTER10)", 30],
      ["Delivery (Yango Delivery)", 57.71],
      ["Platform Fee", 13.5],
      ["VAT (15%)", 51.18],
      ["NHIL (2.5%)", 8.53],
      ["GETFund (2.5%)", 8.53],
      ["Total", 409.45],
    ])
    expect(b.rows.find((r) => r.key === "discount")?.negative).toBe(true)
  })

  it("always foots to the charged total, to the pesewa", () => {
    const b = chargeBreakdown(probe)
    expect(sum(b.rows)).toBe(b.total)
    expect(b.vat + b.nhil + b.getfund).toBeCloseTo(b.taxTotal, 10)
    expect(b.totalBeforeTax).toBe(341.21)
  })

  it("hides zero lines but keeps Subtotal and Total", () => {
    const b = chargeBreakdown({ itemSubtotal: 242.25, shippingSubtotal: 57.71, total: 299.96 })
    // Production today: no tax, no fee, no discount.
    expect(b.rows.map((r) => r.label)).toEqual(["Subtotal", "Delivery", "Total"])
  })

  it("keeps a pickup row even when it is free", () => {
    const b = chargeBreakdown({ itemSubtotal: 100, shippingSubtotal: 0, total: 120, method: "pickup" })
    expect(b.rows.find((r) => r.key === "delivery")).toEqual({
      key: "delivery",
      label: "Pickup",
      amount: 0,
      free: true,
    })
  })

  it("labels levies with the configured rates and hides a 0% levy", () => {
    const b = chargeBreakdown(
      { itemSubtotal: 100, shippingSubtotal: 0, total: 118 },
      { vat: 15, nhil: 3, getfund: 0 }
    )
    expect(b.rows.map((r) => r.label)).toEqual(["Subtotal", "VAT (15%)", "NHIL (3%)", "Total"])
    expect(b.vat + b.nhil).toBe(18)
    expect(b.getfund).toBe(0)
  })

  it("still shows tax charged when no split is configured", () => {
    const b = chargeBreakdown(
      { itemSubtotal: 100, shippingSubtotal: 0, total: 120 },
      { vat: 0, nhil: 0, getfund: 0 }
    )
    expect(b.rows.map((r) => [r.label, r.amount])).toEqual([
      ["Subtotal", 100],
      ["Tax", 20],
      ["Total", 120],
    ])
  })

  it("never shows negative tax when inputs disagree", () => {
    const b = chargeBreakdown({ itemSubtotal: 100, shippingSubtotal: 0, total: 99.99 })
    expect(b.taxTotal).toBe(0)
  })
})

describe("splitLevies", () => {
  it("gives the rounding remainder to the last non-zero levy", () => {
    const l = splitLevies(0.07, { vat: 15, nhil: 2.5, getfund: 2.5 })
    expect(l.map((x) => x.amount)).toEqual([0.05, 0.01, 0.01])
    const l2 = splitLevies(10.01, { vat: 15, nhil: 2.5, getfund: 0 })
    expect(l2.map((x) => x.amount)).toEqual([8.58, 1.43, 0])
  })
})

describe("formatRate", () => {
  it("drops trailing zeros", () => {
    expect(formatRate(15)).toBe("15")
    expect(formatRate(2.5)).toBe("2.5")
  })
})
