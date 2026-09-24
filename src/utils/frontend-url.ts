/**
 * The ONE customer-facing storefront origin, for links we put in front of
 * customers (SMS track link, email base/verify/reset links).
 *
 * `FRONTEND_URL` is a comma-separated LIST since 2026-09-09 — the storefront
 * revalidation hook (utils/storefront-revalidate.ts) needs every live
 * storefront. Reading the raw value as a URL produced links like
 * `https://a.vercel.app,https://app.packaginggeneral.com/track-order?…`
 * in real customer SMS (PG-2026-024, 2026-09-12). Every link builder must
 * go through here. The FIRST entry is the primary; order the env accordingly.
 */
const DEFAULT_SITE = "https://www.packaginggeneral.com"

export function primaryFrontendUrl(): string {
  const first = (process.env.FRONTEND_URL || "")
    .split(",")
    .map((s) => s.trim())
    .find((s) => s.length > 0)
  return (first || DEFAULT_SITE).replace(/\/+$/, "")
}

/**
 * Links follow the storefront the customer used (2026-09-24). Production
 * (www.packaginggeneral.com) and staging (app.packaginggeneral.com) share this
 * backend, so the storefront records its own origin at checkout (cart →
 * order metadata), at sign-up (customer metadata) and on a password-reset
 * request (the reset event's metadata), under this key.
 */
export const STOREFRONT_URL_KEY = "storefront_url"

function originOf(raw: string): URL | null {
  try {
    const url = new URL(raw.trim())
    return url.protocol === "https:" || url.protocol === "http:" ? url : null
  } catch {
    return null
  }
}

/** "www.x.com" and "x.com" are the same storefront (the apex redirects). */
function sameSite(a: string, b: string): boolean {
  const strip = (h: string) => h.toLowerCase().replace(/^www\./, "")
  return strip(a) === strip(b)
}

/**
 * The storefront origin to put in a customer's links: `candidate` when it is
 * one of the `FRONTEND_URL` storefronts (same scheme + host, www-insensitive),
 * returned as the LISTED origin; otherwise the primary. ⚠ The allow-list is
 * the whole point — a recorded value comes from a request, and echoing an
 * arbitrary origin into our real emails would make them a phishing vector.
 */
export function resolveStorefrontUrl(candidate: unknown): string {
  return allowedStorefrontUrl(candidate) ?? primaryFrontendUrl()
}

/** The listed `FRONTEND_URL` origin `candidate` matches, or null. */
function allowedStorefrontUrl(candidate: unknown): string | null {
  if (typeof candidate !== "string" || !candidate.trim()) return null
  const wanted = originOf(candidate)
  if (!wanted) return null
  for (const entry of (process.env.FRONTEND_URL || "").split(",")) {
    const allowed = entry.trim() ? originOf(entry) : null
    if (
      allowed &&
      allowed.protocol === wanted.protocol &&
      allowed.port === wanted.port &&
      sameSite(allowed.hostname, wanted.hostname)
    ) {
      return allowed.origin
    }
  }
  return null
}

/**
 * Header the storefront's server actions send on account requests (sign-up
 * verification, email/password changes, account deletion) naming the
 * storefront the customer is on. Server-to-server, so no CORS involvement.
 */
export const STOREFRONT_URL_HEADER = "x-storefront-url"

/**
 * The storefront for a customer's request: the header when it names an
 * allowed storefront, else the one recorded on `fallbackMetadata` (customer
 * metadata), else the primary.
 */
export function requestStorefrontUrl(
  req: { headers?: Record<string, string | string[] | undefined> },
  fallbackMetadata?: Record<string, unknown> | null
): string {
  const raw = req.headers?.[STOREFRONT_URL_HEADER]
  const header = Array.isArray(raw) ? raw[0] : raw
  return allowedStorefrontUrl(header) ?? storefrontUrlFrom(fallbackMetadata)
}

/** `resolveStorefrontUrl` of the origin recorded on order/cart/customer
 *  metadata; the primary when none was recorded (orders placed before
 *  2026-09-24, admin-created records). */
export function storefrontUrlFrom(
  metadata: Record<string, unknown> | null | undefined
): string {
  return resolveStorefrontUrl(metadata?.[STOREFRONT_URL_KEY])
}
