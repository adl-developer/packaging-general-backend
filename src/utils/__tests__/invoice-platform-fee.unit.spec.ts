import { PLATFORM_FEE_ITEM_FLAG } from "../../api/admin/pg/settings/platform-fee"
import { invoiceBreakdown } from "../invoice-breakdown"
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

describe("invoiceBreakdown with a platform fee", () => {
  // A concrete order: GH₵1,000 goods + GH₵25 fee + GH₵30 delivery, taxed 20%
  // on the goods-plus-fee (1,025 × 0.2 = 205).
  const totals = {
    itemTotal: 1025, // ⚠ goods AND fee — that is what item_total means
    platformFee: 25,
    shippingTotal: 30,
    taxTotal: 205,
    total: 1260,
  }

  it("takes the fee back out of Subtotal", () => {
    const b = invoiceBreakdown(totals)
    expect(b.subtotal).toBe(1000)
    expect(b.platformFee).toBe(25)
  })

  it("keeps the charge column footing to the total", () => {
    const b = invoiceBreakdown(totals)
    expect(
      Math.round(
        (b.subtotal + b.platformFee + b.deliveryFee - b.discount) * 100
      ) / 100
    ).toBe(b.totalBeforeTax)
    expect(Math.round((b.totalBeforeTax + b.taxTotal) * 100) / 100).toBe(
      b.total
    )
  })

  it("still itemises the levies to exactly the tax charged", () => {
    const b = invoiceBreakdown(totals)
    expect(Math.round((b.vat + b.nhil + b.getfund) * 100) / 100).toBe(
      b.taxTotal
    )
  })

  // Every order placed before the fee shipped omits the field entirely.
  it("behaves exactly as before when no fee is passed", () => {
    const b = invoiceBreakdown({
      itemTotal: 1000,
      shippingTotal: 30,
      taxTotal: 206,
      total: 1236,
    })
    expect(b.subtotal).toBe(1000)
    expect(b.platformFee).toBe(0)
  })

  it("absorbs a discount without breaking the footing", () => {
    const b = invoiceBreakdown({
      itemTotal: 1025,
      platformFee: 25,
      shippingTotal: 30,
      discountTotal: 100,
      taxTotal: 185,
      total: 1140,
    })
    expect(b.subtotal).toBe(1000)
    expect(b.platformFee).toBe(25)
    expect(Math.round((b.totalBeforeTax + b.taxTotal) * 100) / 100).toBe(
      b.total
    )
  })
})
