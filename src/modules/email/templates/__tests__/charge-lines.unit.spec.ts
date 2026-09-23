import { chargeBreakdown } from "../../../../utils/charge-breakdown"
import { chargeTotalsLines } from "../base"
import { orderConfirmationEmail } from "../order-confirmation"
import { orderStatusEmail } from "../order-status"

const fmt = (n: number) => `GH₵ ${n.toFixed(2)}`

// Goods 300 − 30 discount, fee 13.50, delivery 57.71, 20% on all.
const breakdown = chargeBreakdown({
  itemSubtotal: 313.5,
  platformFee: 13.5,
  shippingSubtotal: 57.71,
  discountSubtotal: 30,
  total: 409.452,
  deliveryLabel: "Yango Delivery",
})

describe("chargeTotalsLines", () => {
  it("renders the ladder, with the total split off and relabelled", () => {
    const { lines, total } = chargeTotalsLines(breakdown.rows, fmt, "Total Paid")
    expect(lines.map((l) => `${l.label}: ${l.value}`)).toEqual([
      "Subtotal: GH₵ 300.00",
      "Discount: −GH₵ 30.00",
      "Delivery (Yango Delivery): GH₵ 57.71",
      "Platform Fee: GH₵ 13.50",
      "VAT (15%): GH₵ 51.18",
      "NHIL (2.5%): GH₵ 8.53",
      "GETFund (2.5%): GH₵ 8.53",
    ])
    expect(total).toEqual({ label: "Total Paid", value: "GH₵ 409.45" })
  })

  it("shows a free pickup as Free", () => {
    const b = chargeBreakdown({ itemSubtotal: 100, shippingSubtotal: 0, total: 100, method: "pickup" })
    expect(chargeTotalsLines(b.rows, fmt).lines).toContainEqual({ label: "Pickup", value: "Free" })
  })
})

describe("emails itemise the levies", () => {
  const base = {
    customer_email: "ama@example.com",
    customer_name: "Ama",
    order_number: "PG-2026-040",
    items: [{ title: "RSC Cartons", variant: null, quantity: 3, unit_price: 100 }],
    subtotal: 300,
    platform_fee: 13.5,
    shipping_total: 57.71,
    discount_total: 30,
    total: 409.452,
    currency_code: "ghs",
  }

  it("order confirmation: one line per levy, no bundled 'VAT & Levies'", () => {
    const { html, text } = orderConfirmationEmail({ ...base, breakdown })
    for (const label of ["VAT (15%)", "NHIL (2.5%)", "GETFund (2.5%)", "Platform Fee"]) {
      expect(html).toContain(label)
      expect(text).toContain(label)
    }
    expect(html).not.toContain("VAT &amp; Levies")
    expect(text).toContain("Total Paid")
  })

  it("order confirmation without a breakdown derives the same ladder", () => {
    const { text } = orderConfirmationEmail(base)
    expect(text).toContain("VAT (15%)")
    expect(text).toContain("Discount: −")
  })

  it("delivered email lists the ladder above Total Paid", () => {
    const { text } = orderStatusEmail({
      status: "delivered",
      order_number: "PG-2026-040",
      total: 409.452,
      currency_code: "ghs",
      breakdown,
    } as any)
    const vat = text.indexOf("VAT (15%)")
    expect(vat).toBeGreaterThan(-1)
    expect(text.indexOf("Total Paid")).toBeGreaterThan(vat)
  })
})
