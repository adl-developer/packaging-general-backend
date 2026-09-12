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
