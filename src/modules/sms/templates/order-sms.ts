/**
 * SMS copy for transactional order messages. Kept deliberately short — Ghana
 * SMS is billed per 160-char segment (GSM-7), so each message aims to fit one
 * or two segments. Plain text only; no links longer than necessary.
 */

const BRAND = "Packaging General"

/** Ghana-friendly currency string (GH₵) for the small totals shown in SMS. */
export function formatAmount(amount: number, currencyCode = "ghs"): string {
  try {
    return new Intl.NumberFormat("en-GH", {
      style: "currency",
      currency: (currencyCode || "ghs").toUpperCase(),
    }).format(amount)
  } catch {
    return `${(currencyCode || "GHS").toUpperCase()} ${amount.toFixed(2)}`
  }
}

export type OrderSmsContext = {
  /** Customer-facing order number, e.g. "PG-1042". */
  orderNumber: string
  /** First name (or full name) for a friendly greeting; optional. */
  name?: string | null
  /** Absolute order-tracking URL, e.g. https://site/track-order?order=PG-1042 */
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
  return `${hi}thanks for your order! ${ctx.orderNumber} received and is being processed.${total}${track} — ${BRAND}`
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
  switch (status) {
    case "processing":
      return `Good news! Your order ${ctx.orderNumber} is now being prepared for delivery.${track} — ${BRAND}`
    case "shipped":
      return `Your order ${ctx.orderNumber} is on its way!${track} — ${BRAND}`
    case "delivered":
      return `Your order ${ctx.orderNumber} has been delivered. Thank you for choosing ${BRAND}!`
    case "canceled":
      return `Your order ${ctx.orderNumber} has been canceled. If this wasn't expected, please contact us. — ${BRAND}`
    default:
      return null
  }
}
