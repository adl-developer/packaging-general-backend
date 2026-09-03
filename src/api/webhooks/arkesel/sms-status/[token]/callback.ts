import { timingSafeEqual } from "node:crypto"

/**
 * Pure helpers for the Arkesel delivery-report callback route. Kept out of
 * `route.ts` so they can be unit-tested without a Medusa container (the repo
 * convention — see the admin orders route helpers).
 *
 * Arkesel calls the `callback_url` we attach to each send with two query
 * parameters, `sms_id` (the message UUID from the send response) and `status`
 * (DELIVERED, SUBMITTED, QUEUED, NOT_DELIVERED, EXPIRED, PROHIBITED). It has
 * no signing — the only protection is the unguessable token segment in the
 * URL, so the URL must be exempt from auth but the token must match.
 */

const MAX_ID = 64
const MAX_STATUS = 40

export type ArkeselCallback = { smsId: string; status: string }

export function parseArkeselCallback(
  params: Record<string, unknown>
): ArkeselCallback | null {
  const smsId = params.sms_id
  const status = params.status
  if (typeof smsId !== "string" || typeof status !== "string") return null
  const id = smsId.trim()
  const st = status.trim().toLowerCase()
  if (!id || !st) return null
  return { smsId: id.slice(0, MAX_ID), status: st.slice(0, MAX_STATUS) }
}

/** Constant-time compare of the URL token against the configured secret.
 *  False whenever no secret is configured — an unset secret must not become
 *  an open endpoint. */
export function tokenMatches(given: string | undefined, expected: string | undefined): boolean {
  if (!expected || typeof given !== "string") return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}
