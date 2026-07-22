import { createHmac, timingSafeEqual } from "crypto"

/**
 * Opaque order-tracking tokens for emailed/SMS "Track order" links.
 *
 * The old links carried the customer's email + order number as URL params —
 * PII that leaks via forwarded emails, chat apps' link previews, proxies and
 * browser history. A token link (`/track-order?t=…`) carries neither: it is
 * the internal order id plus an HMAC-SHA256 signature, so only the backend
 * can mint one and the backend can always resolve it back to the order.
 *
 * Stateless by design (no migration, valid for every past order): the token
 * is derived, not stored. That also means a token lives as long as the order
 * — the same lifetime the old number+email links effectively had. Rotating
 * ORDER_TRACKING_SECRET invalidates all previously sent links at once.
 *
 * Secret: ORDER_TRACKING_SECRET, falling back to JWT_SECRET (required env),
 * so no new configuration is needed to ship this.
 */

const SIG_CHARS = 27 // base64url chars ≈ 160 bits of the HMAC — ample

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

function sign(orderId: string): string {
  return createHmac("sha256", secret())
    .update(`order-tracking:${orderId}`)
    .digest("base64url")
    .slice(0, SIG_CHARS)
}

/** Mint the opaque token for an order id. */
export function orderTrackingToken(orderId: string): string {
  return `${Buffer.from(orderId, "utf8").toString("base64url")}.${sign(orderId)}`
}

/** Verify a presented token; returns the order id, or null for any tamper/garbage. */
export function verifyOrderTrackingToken(token: string): string | null {
  const dot = token.indexOf(".")
  if (dot <= 0) return null
  let orderId: string
  try {
    orderId = Buffer.from(token.slice(0, dot), "base64url").toString("utf8")
  } catch {
    return null
  }
  if (!orderId) return null
  const presented = Buffer.from(token.slice(dot + 1), "utf8")
  const expected = Buffer.from(sign(orderId), "utf8")
  if (presented.length !== expected.length) return null
  return timingSafeEqual(presented, expected) ? orderId : null
}

/** Absolute storefront tracking URL for an order — the only link emails/SMS use. */
export function buildTrackUrl(orderId: string): string {
  const site = (
    process.env.FRONTEND_URL || "https://www.packaginggeneral.com"
  ).replace(/\/+$/, "")
  return `${site}/track-order?t=${encodeURIComponent(orderTrackingToken(orderId))}`
}

/**
 * Same tracking link, but with `&invoice=1` so the track page opens the
 * invoice dialog as soon as the lookup resolves. This is what every
 * "View Invoice" CTA and the invoice QR code point at — without the flag the
 * customer lands on the tracking page and has to hunt for the button.
 */
export function buildInvoiceUrl(orderId: string): string {
  return `${buildTrackUrl(orderId)}&invoice=1`
}
