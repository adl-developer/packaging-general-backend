import { toGsm7Safe } from "../../../utils/gsm7"

/**
 * SMS copy for transactional order messages. Kept deliberately short — Ghana
 * SMS is billed per 160-char segment (GSM-7), so each message aims to fit one
 * or two segments. Plain text only; no links longer than necessary.
 *
 * ⚠ EVERY body goes through `toGsm7Safe` before it is returned. One character
 * outside the GSM-7 alphabet (₵, an em dash, a curly quote) switches the whole
 * message to UCS-2 — 70-character segments — and the confirmation with
 * "GH₵563.12 … —" cost 4 segments where the same words cost 1 (PG-2026-024,
 * 2026-09-17). Amounts are written "GHS 563.12": there is no cedi sign in
 * GSM-7. Keep the brand sign-off on a plain hyphen.
 */

const BRAND = "Packaging General"

/** "GHS 563.12" — the ISO code, not the ₵ sign, so the SMS stays GSM-7. */
export function formatAmount(amount: number, currencyCode = "ghs"): string {
  const code = (currencyCode || "ghs").toUpperCase()
  const n = Number.isFinite(amount) ? amount : 0
  return `${code} ${n.toFixed(2)}`
}

export type OrderSmsContext = {
  /** Customer-facing order number, e.g. "PG-2026-024". */
  orderNumber: string
  /** First name (or full name) for a friendly greeting; optional. */
  name?: string | null
  /** Absolute order-tracking URL — the SHORT form, e.g. https://site/t/24.iG3oqsoDWx */
  trackUrl?: string | null
}

/** Order placed → confirmation. */
export function orderPlacedSms(
  ctx: OrderSmsContext & { total?: number; currencyCode?: string }
): string {
  const hi = ctx.name ? `Hi ${ctx.name}, ` : ""
  const total =
    typeof ctx.total === "number"
      ? ` Total ${formatAmount(ctx.total, ctx.currencyCode)}.`
      : ""
  const track = ctx.trackUrl ? ` Track: ${ctx.trackUrl}` : ""
  // "received." not "received and is being processed." — with a name, a
  // total and the link the longer wording was 171 chars: a second segment
  // for four words the processing SMS says anyway.
  return toGsm7Safe(
    `${hi}thanks for your order! ${ctx.orderNumber} received.${total}${track} - ${BRAND}`
  )
}

/** Order status transitions a customer should be told about. */
export type OrderSmsStatus =
  | "processing"
  | "shipped"
  | "delivered"
  | "canceled"

/** Status-update SMS body for a given transition. Returns null for statuses
 *  we deliberately don't notify on. */
export function orderStatusSms(
  status: OrderSmsStatus,
  ctx: OrderSmsContext
): string | null {
  const track = ctx.trackUrl ? ` Track: ${ctx.trackUrl}` : ""
  let body: string
  switch (status) {
    case "processing":
      body = `Good news! Your order ${ctx.orderNumber} is now being prepared for delivery.${track} - ${BRAND}`
      break
    case "shipped":
      body = `Your order ${ctx.orderNumber} is on its way!${track} - ${BRAND}`
      break
    case "delivered":
      body = `Your order ${ctx.orderNumber} has been delivered. Thank you for choosing ${BRAND}!`
      break
    case "canceled":
      body = `Your order ${ctx.orderNumber} has been canceled. If this wasn't expected, please contact us. - ${BRAND}`
      break
    default:
      return null
  }
  return toGsm7Safe(body)
}
