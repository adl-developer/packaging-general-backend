/**
 * Pure shaping for the order-detail endpoint. Kept out of route.ts so it is
 * testable without a Medusa container.
 */
import {
  orderItemQuantity,
  orderItemUnitWeightGrams,
} from "../../../../../utils/order-items"

export type CustomizationInput = {
  variant_title?: string | null
  variant?: {
    options?: { option?: { title?: string | null } | null; value?: string | null }[] | null
  } | null
}

export type Customization = {
  size: string | null
  material: string | null
  printing: string | null
  /** The flat variant title, set ONLY when labelled options are unavailable. */
  fallback: string | null
}

const OPTION_KEYS = ["size", "material", "printing"] as const

/**
 * ⚠ `order_line_item.variant_option_values` is NULL on real orders (verified
 * against the live DB, 2026-07-31), so the labelled Size/Material/Printing has
 * to come from the JOINED variant's options. When the variant has since been
 * deleted there is nothing to join to, and the flat `variant_title`
 * ('10" / Brown Kraft') is all that survives on the order — so it is surfaced
 * as an explicit fallback rather than silently showing three empty rows.
 */
export function resolveCustomization(item: CustomizationInput): Customization {
  const out: Customization = {
    size: null,
    material: null,
    printing: null,
    fallback: null,
  }

  for (const opt of item.variant?.options ?? []) {
    const title = (opt?.option?.title ?? "").trim().toLowerCase()
    const value = (opt?.value ?? "").trim()
    if (!value) continue
    const key = OPTION_KEYS.find((k) => k === title)
    if (key) out[key] = value
  }

  const gotAny = OPTION_KEYS.some((k) => out[k] !== null)
  if (!gotAny) {
    out.fallback = (item.variant_title ?? "").trim() || null
  }
  return out
}

export type PaymentInfo = {
  status: string | null
  provider: string | null
  authorized: number
  captured: number
  refunded: number
  channel: string | null
  reference: string | null
  transaction_id: string | null
  paid_at: string | null
  /** Paystack's fee in MAJOR units (their API reports minor units). */
  fee: number | null
  mode: "test" | "live" | null
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? n : 0
}

/**
 * ⚠ Deliberately narrow. The Paystack blob also carries the payer's MoMo
 * number, card authorization and IP address. None of it is mapped: it is
 * customer PII and the portal has no operational use for it. Do not widen
 * this without revisiting the spec's §5.3 decision.
 */
export function mapPayment(
  payment: {
    provider_id?: string | null
    captured_at?: string | Date | null
    data?: Record<string, any> | null
  } | null,
  collection: {
    status?: string | null
    authorized_amount?: unknown
    captured_amount?: unknown
    refunded_amount?: unknown
  } | null
): PaymentInfo | null {
  if (!payment) return null

  const data = payment.data ?? {}
  const tx = (data.paystackTxData ?? {}) as Record<string, any>
  const domain = typeof tx.domain === "string" ? tx.domain : null

  return {
    status: collection?.status ?? null,
    provider: payment.provider_id ?? null,
    authorized: num(collection?.authorized_amount),
    captured: num(collection?.captured_amount),
    refunded: num(collection?.refunded_amount),
    channel: typeof tx.channel === "string" ? tx.channel : null,
    reference:
      (typeof data.paystackTxRef === "string" ? data.paystackTxRef : null) ??
      (typeof tx.reference === "string" ? tx.reference : null),
    transaction_id:
      data.paystackTxId != null ? String(data.paystackTxId) : null,
    paid_at:
      typeof tx.paid_at === "string"
        ? tx.paid_at
        : payment.captured_at
          ? new Date(payment.captured_at).toISOString()
          : null,
    fee: typeof tx.fees === "number" ? tx.fees / 100 : null,
    mode: domain ? (domain === "test" ? "test" : "live") : null,
  }
}

/**
 * The platform fee is charged as a cart LINE (Medusa can only carry money on
 * lines and shipping methods) but it is a service charge, not a product: it
 * is `requires_shipping: false` and flagged `pg_platform_fee` by
 * utils/cart-charges.ts. The admin must show it under Totals, never under
 * Items — and the stage route fulfils it separately (stage/fulfillment-items.ts).
 */
export function isServiceLine(item: {
  metadata?: Record<string, unknown> | null
  requires_shipping?: boolean | null
}): boolean {
  return item.metadata?.pg_platform_fee === true || item.requires_shipping === false
}

export type OrderWeight = {
  /** Sum of unit grams × quantity over the lines that HAVE a weight. */
  total_grams: number
  /** Units across all goods lines, weighed or not. */
  units: number
  /** Goods lines with no usable variant/product weight — the total above is
   *  known to be low by these lines, so the admin says so rather than warn
   *  against a class limit on a number it cannot trust. */
  unweighed_items: number
}

/**
 * What the scheduler sees on the Delivery Setup dialog: the same
 * variant-weight × quantity sum checkout used to pick the Yango class.
 * Service lines (the platform fee) never weigh anything.
 */
export function orderWeight(
  items: Array<
    | (Parameters<typeof orderItemQuantity>[0] &
        Parameters<typeof isServiceLine>[0] &
        Parameters<typeof orderItemUnitWeightGrams>[0])
    | null
    | undefined
  > | null | undefined
): OrderWeight {
  const out: OrderWeight = { total_grams: 0, units: 0, unweighed_items: 0 }
  for (const item of items ?? []) {
    if (!item || isServiceLine(item)) continue
    const quantity = orderItemQuantity(item)
    if (quantity <= 0) continue
    out.units += quantity
    const grams = orderItemUnitWeightGrams(item)
    if (grams == null) {
      out.unweighed_items += 1
      continue
    }
    out.total_grams += grams * quantity
  }
  return out
}

/**
 * Medusa's computed `order.total` (query.graph field) re-adds tax on
 * tax-inclusive goods lines, so on a real order it overstates what was paid
 * (PG-2026-024: 658.12 vs 563.12 charged). The order SUMMARY's
 * `current_order_total` is the accounting figure the payment was taken
 * against — prefer it whenever present.
 */
export function resolveOrderTotal(
  computedTotal: number,
  summaryTotals: { current_order_total?: unknown } | null | undefined
): number {
  const current = Number(summaryTotals?.current_order_total)
  return Number.isFinite(current) && summaryTotals?.current_order_total != null
    ? current
    : computedTotal
}
