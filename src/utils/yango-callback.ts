import { createHmac, timingSafeEqual } from "node:crypto"

/**
 * Yango claim-status callbacks (2026-09-25).
 *
 * Every booking registers `callback_properties.callback_url`; Yango then POSTs
 * to it on each status change, APPENDING `updated_ts=…&claim_id=…` to the URL
 * as given (hence the trailing `?`). The ping carries no status: the webhook
 * re-reads the claim and applies it through `applyClaimUpdate`, the same path
 * as the 5-minute poller (which stays: Yango does not guarantee delivery).
 *
 * Yango signs nothing, so an unguessable path segment is the whole guard
 * (same model as the Arkesel SMS callback). It is DERIVED from JWT_SECRET so
 * there is no extra setting to configure on Render; rotating JWT_SECRET
 * orphans the callbacks of live bookings, which the poller then covers.
 */

export function yangoCallbackToken(): string | null {
  const secret = process.env.JWT_SECRET
  if (!secret) return null
  return createHmac("sha256", secret).update("yango-claim-callback").digest("hex").slice(0, 32)
}

/** The URL for claims/create, or null when it can't be reached publicly
 *  (no MEDUSA_BACKEND_URL, plain http, or no secret). */
export function yangoCallbackUrl(): string | null {
  const token = yangoCallbackToken()
  const base = (process.env.MEDUSA_BACKEND_URL || "").replace(/\/+$/, "")
  if (!token || !/^https:\/\//i.test(base)) return null
  return `${base}/webhooks/yango/claim-status/${token}?`
}

export function yangoCallbackTokenMatches(given: string | undefined): boolean {
  const expected = yangoCallbackToken()
  if (!expected || typeof given !== "string") return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
