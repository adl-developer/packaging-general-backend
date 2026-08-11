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

/** VAT 15 + NHIL 2.5 + GETFund 2.5 = the 20-point bundle (Act 1151).
 *
 *  ⚠ This is now only the DEFAULT. The split is configurable from the admin
 *  portal (Settings → Platform) and stored on the Ghana tax rate's metadata;
 *  callers that can read it should pass it to `invoiceBreakdown` so the
 *  itemised lines match what the store is actually configured to charge.
 *  See `api/admin/pg/settings/levies.ts`. */
export const LEVY_POINTS = { vat: 15, nhil: 2.5, getfund: 2.5 } as const
export const LEVY_TOTAL_POINTS = 20

export type LevyPoints = { vat: number; nhil: number; getfund: number }

const round2 = (n: number) => Math.round(n * 100) / 100

export type InvoiceTotalsInput = {
  /**
   * Order `item_total`.
   *
   * ⚠ This INCLUDES the platform fee when one was charged, because the fee is
   * a line item — Medusa has no other way to charge it. Pass `platformFee` too
   * and it is subtracted back out here, so `subtotal` stays what the word
   * means to a customer: the goods.
   */
  itemTotal: number
  /**
   * The platform fee charged on this order, from the flagged line item (see
   * `api/admin/pg/settings/platform-fee.ts`). 0 or omitted on the orders —
   * every order before 2026-08-10 — that predate the fee.
   */
  platformFee?: number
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
  /** Goods only — the platform fee has been taken back out. */
  subtotal: number
  /** The configured platform fee charged on this order (0 when none). */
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

export function invoiceBreakdown(
  input: InvoiceTotalsInput,
  /** The levy split to itemise by. Defaults to the statutory Act 1151 one. */
  points: LevyPoints = LEVY_POINTS
): InvoiceBreakdown {
  // The fee rides inside `item_total` because it is a line item; pull it back
  // out so the two rows don't double-count it and `subtotal` means "goods".
  const platformFee = round2(Number(input.platformFee) || 0)
  const subtotal = round2((Number(input.itemTotal) || 0) - platformFee)
  const deliveryFee = round2(Number(input.shippingTotal) || 0)
  const discount = round2(Number(input.discountTotal) || 0)
  const taxTotal = round2(Number(input.taxTotal) || 0)
  const total = round2(Number(input.total) || 0)

  // Proportional to each levy's share of the configured bundle — NOT of a
  // fixed 20. A store configured at 16/2/2 splits by 20ths of 20; one at
  // 15/2.5/2.5 by 20ths of 20. Using a hard-coded denominator would mis-split
  // the moment the configured total stopped being 20.
  //
  // The lines still always sum to the tax ACTUALLY charged on the order, so a
  // historical order charged at a different rate is itemised correctly for its
  // own total — only the distribution between the three lines follows today's
  // configuration.
  const totalPoints = points.vat + points.nhil + points.getfund || LEVY_TOTAL_POINTS
  const vat = round2((taxTotal * points.vat) / totalPoints)
  const nhil = round2((taxTotal * points.nhil) / totalPoints)
  // Remainder, so the three levy lines always sum to exactly `taxTotal`.
  const getfund = round2(taxTotal - vat - nhil)

  return {
    subtotal,
    platformFee,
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
