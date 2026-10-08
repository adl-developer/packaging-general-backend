import { toGsm7Safe } from "../../../utils/gsm7"
import { addressLine } from "../../../utils/pickup"
import {
  formatCourierPhone,
  type CustomerCourier,
} from "../../yango-delivery/courier-details"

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

const DELIVERY_PAID =
  "No need to pay for delivery again - it was included in your order total."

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
  /** Customer self-pickup (2026-09-22). Absent = "delivery" — every message
   *  written before pickup existed reads exactly as it did. */
  method?: "delivery" | "pickup" | null
  /** Where to collect, for the ready-for-pickup message. */
  pickup?: {
    address: string
    city?: string | null
    phone?: string | null
    mapsUrl?: string | null
  } | null
  /** The Yango courier, for the on-its-way message ONLY. Set by the
   *  subscriber once the courier has picked up (`customerCourier`); null when
   *  staff marked the order in transit themselves. */
  courier?: CustomerCourier | null
  /** Money returned: the cancellation's refunded total, or THIS refund for
   *  "refunded". Null/absent on a cancel = nothing was refunded. */
  refundAmount?: number | null
  currencyCode?: string | null
}

/** " Courier: Kwame A., Toyota Corolla, GR 1234-24. Call +233… ext 0163."
 *  Pushes the message to two segments: accepted for the details (2026-09-24). */
function courierLine(c: CustomerCourier | null | undefined): string {
  if (!c) return ""
  const who = [c.name, c.vehicle].filter(Boolean).join(", ")
  const phone = c.phone ? formatCourierPhone(c.phone, c.ext) : ""
  if (who) return ` Courier: ${who}.${phone ? ` Call ${phone}.` : ""}`
  return phone ? ` Call your courier on ${phone}.` : ""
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
  | "ready_for_pickup"
  | "shipped"
  | "delivered"
  | "canceled"
  | "refunded"

/** Status-update SMS body for a given transition. Returns null for statuses
 *  we deliberately don't notify on. */
export function orderStatusSms(
  status: OrderSmsStatus,
  ctx: OrderSmsContext
): string | null {
  const track = ctx.trackUrl ? ` Track: ${ctx.trackUrl}` : ""
  const pickup = ctx.method === "pickup"
  let body: string
  switch (status) {
    case "processing":
      body = pickup
        ? `Good news! Your order ${ctx.orderNumber} is now being prepared for pickup. We'll text you when it's ready.${track} - ${BRAND}`
        : `Good news! Your order ${ctx.orderNumber} is now being prepared for delivery.${track} - ${BRAND}`
      break
    case "ready_for_pickup": {
      // No track link here: the address, number and map ARE the message, and
      // each extra link is another billed segment.
      const p = ctx.pickup
      const where = p ? ` at ${addressLine(p.address, p.city)}` : ""
      const call = p?.phone ? ` Call ${p.phone} before you come.` : ""
      const map = p?.mapsUrl ? ` Map: ${p.mapsUrl}` : ""
      body = `Your order ${ctx.orderNumber} is ready for pickup${where}.${call}${map} - ${BRAND}`
      break
    }
    case "shipped":
      // Riders were asking customers to pay for delivery on arrival (client,
      // 2026-10-08). The fee is charged at checkout, so say so. Costs the
      // courier-less message a second segment; accepted.
      body = `Your order ${ctx.orderNumber} is on its way! ${DELIVERY_PAID}${courierLine(ctx.courier)}${track} - ${BRAND}`
      break
    case "delivered":
      body = pickup
        ? `Your order ${ctx.orderNumber} has been collected. Thank you for choosing ${BRAND}!`
        : `Your order ${ctx.orderNumber} has been delivered. Thank you for choosing ${BRAND}!`
      break
    case "canceled":
      // One combined message when the cancel also refunded (user decision
      // 2026-09-28): the amount rides on the cancellation, no second SMS.
      body =
        ctx.refundAmount != null
          ? `Your order ${ctx.orderNumber} has been canceled. A refund of ${formatAmount(ctx.refundAmount, ctx.currencyCode ?? undefined)} has been sent to your original payment method. - ${BRAND}`
          : `Your order ${ctx.orderNumber} has been canceled. If this wasn't expected, please contact us. - ${BRAND}`
      break
    case "refunded":
      // Issue Refund on a delivered order. No amount → nothing true to say.
      if (ctx.refundAmount == null) return null
      body = `A refund of ${formatAmount(ctx.refundAmount, ctx.currencyCode ?? undefined)} for order ${ctx.orderNumber} has been sent to your original payment method. It may take a few business days to show. - ${BRAND}`
      break
    default:
      return null
  }
  return toGsm7Safe(body)
}
