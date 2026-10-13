/**
 * Which API errors are worth a Sentry event (2026-10-13).
 *
 * Every error reaching the API error handler used to be reported, so Sentry
 * filled with ordinary refusals: wrong passwords, a mistyped order number on
 * Track Order, requests without a publishable key, a duplicate promo code,
 * carts that no longer exist. Those are the API working as designed, and they
 * buried the real failures.
 *
 * Rule: a CLIENT refusal (Medusa's not_found / not_allowed / invalid_data /
 * duplicate_error / unauthorized / conflict types, or any explicit 4xx status)
 * is not reported — EXCEPT on the money path (cart completion, payment
 * collections/sessions, the payment webhook `/hooks/payment/...`), where an "expected" refusal is
 * exactly how the 2026-10-06 callback bug first showed up. Everything else
 * (crashes, unexpected_state, db_error, payment errors, plain Errors) is
 * reported as before.
 */

const CLIENT_ERROR_TYPES = new Set([
  "not_found",
  "not_allowed",
  "invalid_data",
  "invalid_argument",
  "duplicate_error",
  "unauthorized",
  "forbidden",
  "conflict",
])

/** Routes where even a client refusal is reported. */
const ALWAYS_REPORT_PATHS = [
  /^\/store\/carts\/[^/]+\/complete\b/,
  /^\/store\/payment-collections\b/,
  /^\/hooks\/payment\b/,
]

function statusOf(error: unknown): number | null {
  const e = error as { status?: unknown; statusCode?: unknown }
  const raw = e?.status ?? e?.statusCode
  return typeof raw === "number" ? raw : null
}

export function shouldReportToSentry(error: unknown, path: string | undefined): boolean {
  const cleanPath = (path ?? "").split("?")[0]
  if (ALWAYS_REPORT_PATHS.some((re) => re.test(cleanPath))) return true

  const type = (error as { type?: unknown })?.type
  if (typeof type === "string" && CLIENT_ERROR_TYPES.has(type)) return false

  const status = statusOf(error)
  if (status !== null && status >= 400 && status < 500) return false

  return true
}
