/**
 * The charge breakdown — ONE ladder for every surface that shows what an
 * order (or cart) costs (client, 2026-09-23):
 *
 *   Subtotal → Discount → Delivery → Platform Fee → VAT → NHIL → GETFund → Total
 *
 * Every line above the levies is BEFORE tax and the levies sit on top, so the
 * rows add up to the Total exactly. Zero lines are hidden, except Subtotal,
 * Total and a pickup order's "Pickup · Free" (which says HOW the order is
 * fulfilled, not just what it costs).
 *
 * Consumers: order lookup (tracking page + receipt dialog), the receipt
 * (email + admin view), the confirmation and status emails, the admin order
 * detail and the orders CSV. The storefront keeps a twin for the LIVE cart
 * (`storefront/src/lib/charge-breakdown.ts`) — separate repos, same rules;
 * change both together.
 *
 * ── Why the inputs are Medusa's *_subtotal fields ───────────────────────────
 * Medusa's `item_total` / `shipping_total` / `discount_total` all INCLUDE tax.
 * The old receipt fed those into a before-tax ladder, which showed tax twice
 * inside Subtotal and Delivery and subtracted the discount twice. Verified
 * against Medusa's own totals code (2026-09-23): for tax-exclusive lines,
 *   item_subtotal − discount_subtotal + shipping_subtotal + tax_total = total
 * where item_subtotal includes the platform-fee line (it is a line item).
 *
 * ── Ghana levies are a PRESENTATION split ──────────────────────────────────
 * Medusa charges ONE rate (the sum). The configured split (Settings →
 * Platform, `levy-config.ts`) divides the order's tax proportionally; the last
 * non-zero levy takes the rounding remainder. The tax itself is derived as
 * `total − (every line above it)`, so the rows ALWAYS foot to the amount
 * actually charged, to the pesewa — Medusa's totals are unrounded (409.452)
 * and the displayed lines are not.
 */

import type { FulfillmentMethod } from "./pickup"

export type LevyKey = "vat" | "nhil" | "getfund"
export type LevyPoints = { vat: number; nhil: number; getfund: number }

/** VAT 15 + NHIL 2.5 + GETFund 2.5 (Act 1151, from 2026-01-01). Only the
 *  default — callers pass the configured split from `getConfiguredLevies`. */
export const LEVY_POINTS: LevyPoints = { vat: 15, nhil: 2.5, getfund: 2.5 }

const LEVY_NAMES: Record<LevyKey, string> = {
  vat: "VAT",
  nhil: "NHIL",
  getfund: "GETFund",
}
const LEVY_ORDER: LevyKey[] = ["vat", "nhil", "getfund"]

export type ChargeRowKey =
  | "subtotal"
  | "discount"
  | "delivery"
  | "platform_fee"
  | LevyKey
  /** Only when tax was charged but no split is configured (all levies 0). */
  | "tax"
  | "total"

export type ChargeRow = {
  key: ChargeRowKey
  /** Display label, e.g. "VAT (15%)", "Delivery (Yango Delivery)". */
  label: string
  /** Always positive; `negative` says the row is subtracted (discount). */
  amount: number
  negative?: boolean
  /** A zero-cost pickup row — render "Free", not "GH₵ 0.00". */
  free?: boolean
}

export type LevyLine = {
  key: LevyKey
  label: string
  /** Configured percentage points, e.g. 15. */
  rate: number
  amount: number
}

export type ChargeBreakdown = {
  /** Goods before tax and before discount — the platform fee taken out. */
  subtotal: number
  /** Before-tax discount (Medusa `discount_subtotal`). */
  discount: number
  /** Before-tax delivery (Medusa `shipping_subtotal`). */
  deliveryFee: number
  /** Before-tax platform fee, from the order's own flagged line. */
  platformFee: number
  totalBeforeTax: number
  vat: number
  nhil: number
  getfund: number
  /** vat + nhil + getfund — what the rows show as tax. */
  taxTotal: number
  total: number
  levies: LevyLine[]
  /** The ladder to render, zero lines already hidden. */
  rows: ChargeRow[]
}

export type ChargeBreakdownInput = {
  /** Medusa `item_subtotal` — before tax/discount, INCLUDES the fee line. */
  itemSubtotal: number
  /** Before-tax fee from the flagged line (`orderPlatformFeeTotal`). */
  platformFee?: number
  /** Medusa `shipping_subtotal`. */
  shippingSubtotal: number
  /** Medusa `discount_subtotal`. */
  discountSubtotal?: number
  /** Medusa `total` — the amount actually charged. */
  total: number
  method?: FulfillmentMethod
  /** Shipping method name, e.g. "Yango Delivery". */
  deliveryLabel?: string | null
  /** Promo code(s), e.g. "PGEASTER10". */
  discountLabel?: string | null
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100

/** "15" / "2.5" — no trailing zeros. */
export function formatRate(points: number): string {
  return String(Math.round(points * 100) / 100)
}

/**
 * Split `tax` across the configured levies. The last levy with a non-zero
 * rate takes the rounding remainder, so the amounts always sum to `tax`.
 */
export function splitLevies(tax: number, points: LevyPoints): LevyLine[] {
  const keys = LEVY_ORDER.filter((k) => (Number(points[k]) || 0) > 0)
  const totalPoints = keys.reduce((s, k) => s + Number(points[k]), 0)
  let allocated = 0
  return LEVY_ORDER.map((key) => {
    const rate = Math.max(0, Number(points[key]) || 0)
    let amount = 0
    if (rate > 0 && totalPoints > 0) {
      amount =
        key === keys[keys.length - 1]
          ? round2(tax - allocated)
          : round2((tax * rate) / totalPoints)
      allocated = round2(allocated + amount)
    }
    return {
      key,
      label: `${LEVY_NAMES[key]} (${formatRate(rate)}%)`,
      rate,
      amount,
    }
  })
}

export function chargeBreakdown(
  input: ChargeBreakdownInput,
  points: LevyPoints = LEVY_POINTS
): ChargeBreakdown {
  const platformFee = round2(input.platformFee ?? 0)
  const subtotal = round2(round2(input.itemSubtotal) - platformFee)
  const discount = round2(input.discountSubtotal ?? 0)
  const deliveryFee = round2(input.shippingSubtotal)
  const total = round2(input.total)
  const totalBeforeTax = round2(subtotal - discount + deliveryFee + platformFee)
  // Derived, not read: guarantees the rows foot to what was charged.
  const taxTotal = Math.max(0, round2(total - totalBeforeTax))

  const levies = splitLevies(taxTotal, points)
  const leviesSum = round2(levies.reduce((s, l) => s + l.amount, 0))
  const byKey = (k: LevyKey) => levies.find((l) => l.key === k)?.amount ?? 0

  const rows: ChargeRow[] = [{ key: "subtotal", label: "Subtotal", amount: subtotal }]
  if (discount > 0) {
    rows.push({
      key: "discount",
      label: input.discountLabel ? `Discount (${input.discountLabel})` : "Discount",
      amount: discount,
      negative: true,
    })
  }
  if (input.method === "pickup") {
    rows.push({ key: "delivery", label: "Pickup", amount: deliveryFee, free: deliveryFee === 0 })
  } else if (deliveryFee > 0) {
    rows.push({
      key: "delivery",
      label: input.deliveryLabel ? `Delivery (${input.deliveryLabel})` : "Delivery",
      amount: deliveryFee,
    })
  }
  if (platformFee > 0) {
    rows.push({ key: "platform_fee", label: "Platform Fee", amount: platformFee })
  }
  for (const l of levies) {
    if (l.amount > 0) rows.push({ key: l.key, label: l.label, amount: l.amount })
  }
  // Tax was charged but no split is configured (every levy at 0%): still
  // show it — hiding a charged amount would stop the rows adding up.
  if (taxTotal > 0 && leviesSum === 0) {
    rows.push({ key: "tax", label: "Tax", amount: taxTotal })
  }
  rows.push({ key: "total", label: "Total", amount: total })

  return {
    subtotal,
    discount,
    deliveryFee,
    platformFee,
    totalBeforeTax,
    vat: byKey("vat"),
    nhil: byKey("nhil"),
    getfund: byKey("getfund"),
    taxTotal,
    total,
    levies,
    rows,
  }
}

/** The Medusa order/cart fields `chargeBreakdownFromTotals` reads. */
export const CHARGE_BREAKDOWN_FIELDS = [
  "item_subtotal",
  "shipping_subtotal",
  "discount_subtotal",
  "tax_total",
  "total",
] as const

/** Convenience for a loaded order/cart row carrying CHARGE_BREAKDOWN_FIELDS. */
export function chargeBreakdownFromTotals(
  order: {
    item_subtotal?: unknown
    shipping_subtotal?: unknown
    discount_subtotal?: unknown
    total?: unknown
  },
  extra: Omit<ChargeBreakdownInput, "itemSubtotal" | "shippingSubtotal" | "discountSubtotal" | "total">,
  points?: LevyPoints
): ChargeBreakdown {
  return chargeBreakdown(
    {
      ...extra,
      itemSubtotal: Number(order.item_subtotal ?? 0),
      shippingSubtotal: Number(order.shipping_subtotal ?? 0),
      discountSubtotal: Number(order.discount_subtotal ?? 0),
      total: Number(order.total ?? 0),
    },
    points
  )
}
