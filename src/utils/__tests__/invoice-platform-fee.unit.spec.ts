import { PLATFORM_FEE_ITEM_FLAG } from "../../api/admin/pg/settings/platform-fee"
import { chargeBreakdown } from "../charge-breakdown"
import { orderPlatformFeeTotal } from "../platform-fee-config"

/**
 * The platform fee is charged as a LINE ITEM, so it is already inside the
 * order's `item_total`. Every test here is guarding the one arithmetic mistake
 * that follows from forgetting that: showing it twice, once inside Subtotal
 * and again on its own row.
 */

describe("orderPlatformFeeTotal", () => {
  const feeLine = (unitPrice: number) => ({
    unit_price: unitPrice,
    detail: { quantity: 1, unit_price: unitPrice },
    metadata: { [PLATFORM_FEE_ITEM_FLAG]: true },
  })
  const goodsLine = {
    unit_price: 100,
    detail: { quantity: 2, unit_price: 100 },
    metadata: { notes: "fragile" },
  }

  it("is 0 for orders placed before the fee existed", () => {
    expect(orderPlatformFeeTotal([goodsLine])).toBe(0)
    expect(orderPlatformFeeTotal([])).toBe(0)
    expect(orderPlatformFeeTotal(null)).toBe(0)
  })

  it("reads the flagged line's charged amount", () => {
    expect(orderPlatformFeeTotal([goodsLine, feeLine(12.5)])).toBe(12.5)
  })

  // ⚠ Reads `detail.unit_price`, not `unit_price` — the Medusa v2 order gotcha
  // that produced GH₵NaN invoices once already (see utils/order-items.ts).
  it("prefers the OrderItem detail's version-specific price", () => {
    expect(
      orderPlatformFeeTotal([
        {
          unit_price: 99,
          detail: { quantity: 1, unit_price: 12.5 },
          metadata: { [PLATFORM_FEE_ITEM_FLAG]: true },
        },
      ])
    ).toBe(12.5)
  })
})

describe("chargeBreakdown with a platform fee", () => {
  // GH₵1,000 goods + GH₵25 fee + GH₵30 delivery, taxed 20% on all of it:
  // (1,000 + 25 + 30) × 0.2 = 211 → total 1,266.
  const totals = {
    itemSubtotal: 1025, // ⚠ goods AND fee — the fee is a line item
    platformFee: 25,
    shippingSubtotal: 30,
    total: 1266,
  }

  it("takes the fee back out of Subtotal", () => {
    const b = chargeBreakdown(totals)
    expect(b.subtotal).toBe(1000)
    expect(b.platformFee).toBe(25)
  })

  it("keeps the ladder footing to the total", () => {
    const b = chargeBreakdown(totals)
    expect(b.totalBeforeTax).toBe(1055)
    expect(b.taxTotal).toBe(211)
    expect(Math.round((b.totalBeforeTax + b.taxTotal) * 100) / 100).toBe(b.total)
    expect(Math.round((b.vat + b.nhil + b.getfund) * 100) / 100).toBe(b.taxTotal)
  })

  // Every order placed before the fee shipped has no fee line.
  it("shows no fee row when no fee was charged", () => {
    const b = chargeBreakdown({ itemSubtotal: 1000, shippingSubtotal: 30, total: 1236 })
    expect(b.subtotal).toBe(1000)
    expect(b.platformFee).toBe(0)
    expect(b.rows.some((r) => r.key === "platform_fee")).toBe(false)
  })

  it("absorbs a discount without breaking the footing", () => {
    // (1,000 − 100 + 25 + 30) × 1.2 = 1,146
    const b = chargeBreakdown({ ...totals, discountSubtotal: 100, total: 1146 })
    expect(b.subtotal).toBe(1000)
    expect(b.discount).toBe(100)
    expect(b.taxTotal).toBe(191)
    expect(Math.round((b.totalBeforeTax + b.taxTotal) * 100) / 100).toBe(b.total)
  })
})
