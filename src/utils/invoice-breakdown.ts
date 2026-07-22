/**
 * The invoice charge breakdown — the single source of truth for what the
 * "Invoice" view shows, on screen and in email.
 *
 * ⚠ Ghana levies are a PRESENTATION split, not how the order was charged.
 * The backend charges ONE flat 20% tax rate (Act 1151, effective 2026-01-01:
 * VAT 15 + NHIL 2.5 + GETFund 2.5, no cascading), so the order carries a
 * single `tax_total`. Customers expect the statutory lines itemized on a tax
 * document, so we split that one number across the three levies by their
 * share of the 20-point bundle. GETFund takes the rounding remainder, which
 * guarantees vat + nhil + getfund === tax_total to the pesewa — the lines can
 * never disagree with the amount actually charged.
 *
 * `totalBeforeTax` is derived as `total − tax` (not `subtotal + delivery`) so
 * any discount is absorbed correctly and the column always foots to `total`.
 *
 * ⚠ The storefront mirrors this in `components/track-order/track-order.tsx`
 * (`buildInvoice`). They are separate repos and cannot share a module — keep
 * the two in step, or the emailed invoice will disagree with the on-screen one.
 */

/** VAT 15 + NHIL 2.5 + GETFund 2.5 = the 20-point bundle. */
export const LEVY_POINTS = { vat: 15, nhil: 2.5, getfund: 2.5 } as const
export const LEVY_TOTAL_POINTS = 20

const round2 = (n: number) => Math.round(n * 100) / 100

export type InvoiceTotalsInput = {
  /** Order `item_total` — goods only, before delivery and tax. */
  itemTotal: number
  /** Order `shipping_total`. */
  shippingTotal: number
  /** Order `tax_total` — the single flat-rate figure actually charged. */
  taxTotal: number
  /** Order `discount_total` (0 when none). */
  discountTotal?: number
  /** Order `total` — the authoritative amount charged. */
  total: number
}

export type InvoiceBreakdown = {
  subtotal: number
  /** Reserved line — no platform fee is charged today. */
  platformFee: number
  deliveryFee: number
  discount: number
  totalBeforeTax: number
  vat: number
  nhil: number
  getfund: number
  taxTotal: number
  total: number
}

export function invoiceBreakdown(input: InvoiceTotalsInput): InvoiceBreakdown {
  const subtotal = round2(Number(input.itemTotal) || 0)
  const deliveryFee = round2(Number(input.shippingTotal) || 0)
  const discount = round2(Number(input.discountTotal) || 0)
  const taxTotal = round2(Number(input.taxTotal) || 0)
  const total = round2(Number(input.total) || 0)

  const vat = round2((taxTotal * LEVY_POINTS.vat) / LEVY_TOTAL_POINTS)
  const nhil = round2((taxTotal * LEVY_POINTS.nhil) / LEVY_TOTAL_POINTS)
  // Remainder, so the three levy lines always sum to exactly `taxTotal`.
  const getfund = round2(taxTotal - vat - nhil)

  return {
    subtotal,
    platformFee: 0,
    deliveryFee,
    discount,
    totalBeforeTax: round2(total - taxTotal),
    vat,
    nhil,
    getfund,
    taxTotal,
    total,
  }
}
