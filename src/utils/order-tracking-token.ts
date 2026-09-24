import { primaryFrontendUrl } from "./frontend-url"
import { createHmac, timingSafeEqual } from "crypto"

/**
 * Opaque order-tracking tokens for emailed/SMS "Track order" links.
 *
 * The old links carried the customer's email + order number as URL params —
 * PII that leaks via forwarded emails, chat apps' link previews, proxies and
 * browser history. A token link carries neither: it is an order identifier
 * plus an HMAC-SHA256 signature, so only the backend can mint one and the
 * backend can always resolve it back to the order.
 *
 * Two formats, both verified (links already in customers' hands must keep
 * working; the invoice QR codes encode them too):
 *
 *   SHORT (2026-09-17, what every new link uses):  `/t/24.iG3oqsoDWx`
 *     `<display_id>.<10 base64url chars of the HMAC>` — 13-ish characters.
 *     Built for SMS: the old link was ~140 characters and pushed every
 *     confirmation past one segment. 10 chars ≈ 60 bits of signature, behind
 *     the order-lookup rate limiter (20 tries / 5 min per token key) — not
 *     brute-forceable. The display id is public anyway (it is the order
 *     number printed on every document).
 *
 *   LEGACY:  `/track-order?t=b3JkZXJfMDFN….iG3oqsoDWxomIjbPbLyo8Ot81da`
 *     `<base64url(order id)>.<27 base64url chars>`. Never minted any more.
 *
 * The two can't collide: a legacy token's first segment is base64url of
 * "order_…", never all digits.
 *
 * Stateless by design (no migration, valid for every past order): the token
 * is derived, not stored. It lives as long as the order. Rotating
 * ORDER_TRACKING_SECRET invalidates all previously sent links at once.
 *
 * Secret: ORDER_TRACKING_SECRET, falling back to JWT_SECRET (required env),
 * so no new configuration is needed.
 */

const LEGACY_SIG_CHARS = 27 // ≈ 160 bits
const SHORT_SIG_CHARS = 10 // ≈ 60 bits — see the header

function secret(): string {
  const s = process.env.ORDER_TRACKING_SECRET || process.env.JWT_SECRET
  if (!s) {
    // JWT_SECRET is enforced at boot by medusa-config's requireEnv; this only
    // trips in a misconfigured script context.
    throw new Error(
      "order-tracking-token: set ORDER_TRACKING_SECRET or JWT_SECRET"
    )
  }
  return s
}

function hmac(message: string, chars: number): string {
  return createHmac("sha256", secret())
    .update(message)
    .digest("base64url")
    .slice(0, chars)
}

function signLegacy(orderId: string): string {
  return hmac(`order-tracking:${orderId}`, LEGACY_SIG_CHARS)
}

function signShort(displayId: number): string {
  return hmac(`order-tracking:v2:${displayId}`, SHORT_SIG_CHARS)
}

/** A usable display id: a positive integer. */
function asDisplayId(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null
}

/** Mint the LEGACY-format token for an order id. Kept for the verifier's
 *  tests and for any caller without a display id; new links use
 *  `shortOrderTrackingToken`. */
export function orderTrackingToken(orderId: string): string {
  return `${Buffer.from(orderId, "utf8").toString("base64url")}.${signLegacy(orderId)}`
}

/** Mint the SHORT token for an order's display id — e.g. "24.iG3oqsoDWx". */
export function shortOrderTrackingToken(displayId: number): string {
  const id = asDisplayId(displayId)
  if (id == null) {
    throw new Error(`order-tracking-token: invalid display id ${String(displayId)}`)
  }
  return `${id}.${signShort(id)}`
}

export type VerifiedTrackingToken =
  | { kind: "id"; orderId: string }
  | { kind: "display_id"; displayId: number }

/**
 * Verify a presented token of EITHER format. Returns what it identifies, or
 * null for any tamper/garbage. Constant-time on the signature compare.
 */
export function verifyTrackingToken(token: string): VerifiedTrackingToken | null {
  if (typeof token !== "string") return null
  const dot = token.indexOf(".")
  if (dot <= 0) return null
  const head = token.slice(0, dot)
  const presented = Buffer.from(token.slice(dot + 1), "utf8")

  if (/^\d+$/.test(head)) {
    const displayId = asDisplayId(head)
    if (displayId == null || String(displayId) !== head) return null
    const expected = Buffer.from(signShort(displayId), "utf8")
    if (presented.length !== expected.length) return null
    return timingSafeEqual(presented, expected)
      ? { kind: "display_id", displayId }
      : null
  }

  let orderId: string
  try {
    orderId = Buffer.from(head, "base64url").toString("utf8")
  } catch {
    return null
  }
  if (!orderId) return null
  const expected = Buffer.from(signLegacy(orderId), "utf8")
  if (presented.length !== expected.length) return null
  return timingSafeEqual(presented, expected) ? { kind: "id", orderId } : null
}

/** Legacy-shaped verifier: the order id for a LEGACY token, else null. Short
 *  tokens don't carry an order id — use `verifyTrackingToken`. */
export function verifyOrderTrackingToken(token: string): string | null {
  const v = verifyTrackingToken(token)
  return v?.kind === "id" ? v.orderId : null
}

/**
 * Absolute storefront tracking URL for an order — the only link emails/SMS
 * use. With a display id it is the SHORT form (`/t/<token>`, which the
 * storefront redirects to the track page); without one it falls back to the
 * legacy query-string form so a caller that hasn't loaded `display_id` still
 * gets a working link.
 */
export function buildTrackUrl(
  orderId: string,
  displayId?: number | string | null,
  /** The storefront the order was placed on (`storefrontUrlFrom(order.metadata)`).
   *  Omitted = the primary storefront. */
  site: string = primaryFrontendUrl()
): string {
  const id = asDisplayId(displayId)
  if (id != null) {
    return `${site}/t/${shortOrderTrackingToken(id)}`
  }
  return `${site}/track-order?t=${encodeURIComponent(orderTrackingToken(orderId))}`
}

/**
 * Same tracking link, but with `invoice=1` so the track page opens the
 * invoice dialog as soon as the lookup resolves. This is what every
 * "View Invoice" CTA and the invoice QR code point at — without the flag the
 * customer lands on the tracking page and has to hunt for the button.
 * ⚠ The param name is frozen: receipts and QR codes already printed carry it.
 */
export function buildInvoiceUrl(
  orderId: string,
  displayId?: number | string | null,
  site?: string
): string {
  const url = buildTrackUrl(orderId, displayId, site)
  return `${url}${url.includes("?") ? "&" : "?"}invoice=1`
}
