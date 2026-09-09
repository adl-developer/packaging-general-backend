/**
 * Tell the storefront(s) that cached catalogue / promotion / site-content data
 * changed, so their shared Next.js Data Cache drops it now instead of at the
 * end of its hour-long life. Counterpart of the storefront's
 * `src/app/api/revalidate/route.ts`.
 *
 * `FRONTEND_URL` is a comma-separated list because there are two live
 * storefronts (the production alias and the staging domain) with separate
 * caches — every one of them must be told. `STOREFRONT_REVALIDATE_SECRET`
 * must equal the storefront's `REVALIDATE_SECRET`.
 *
 * Fire-and-forget by contract: NEVER throws, never blocks a save on a slow
 * storefront (5 s cap per site), logs and moves on. An admin save must not
 * fail because a cache could not be told about it — the entry expires on its
 * own within the hour anyway.
 */

export const STOREFRONT_CACHE_TAGS = {
  catalog: "pg-catalog",
  categories: "pg-categories",
  promotions: "pg-promotions",
  siteContent: "pg-site-content",
} as const

export type StorefrontCacheTag =
  (typeof STOREFRONT_CACHE_TAGS)[keyof typeof STOREFRONT_CACHE_TAGS]

type LoggerLike = {
  warn: (message: string) => void
  info?: (message: string) => void
}

export type NotifyOptions = {
  frontendUrl?: string
  secret?: string
  fetch?: typeof fetch
  logger?: LoggerLike
  timeoutMs?: number
}

/** One `/api/revalidate` endpoint per distinct storefront base URL. */
export function revalidateTargets(frontendUrl: string | undefined): string[] {
  const seen = new Set<string>()
  for (const raw of (frontendUrl ?? "").split(",")) {
    const base = raw.trim().replace(/\/+$/, "")
    if (base) seen.add(`${base}/api/revalidate`)
  }
  return [...seen]
}

let warnedMissingSecret = false

export async function notifyStorefrontRevalidate(
  tags: readonly StorefrontCacheTag[],
  options: NotifyOptions = {}
): Promise<void> {
  // An option that is PRESENT wins even when undefined — callers (and tests)
  // may say "no secret" explicitly; only an absent key reads the environment.
  const frontendUrl =
    "frontendUrl" in options ? options.frontendUrl : process.env.FRONTEND_URL
  const secret =
    "secret" in options ? options.secret : process.env.STOREFRONT_REVALIDATE_SECRET
  const doFetch = options.fetch ?? fetch
  const logger = options.logger ?? console
  const timeoutMs = options.timeoutMs ?? 5_000

  const targets = revalidateTargets(frontendUrl)
  if (!targets.length || !tags.length) return

  if (!secret) {
    if (!warnedMissingSecret) {
      warnedMissingSecret = true
      logger.warn(
        "[storefront-revalidate] STOREFRONT_REVALIDATE_SECRET is not set — storefront caches will refresh on their own schedule only"
      )
    }
    return
  }

  await Promise.all(
    targets.map(async (url) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const res = await doFetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-revalidate-secret": secret,
          },
          body: JSON.stringify({ tags }),
          signal: controller.signal,
        })
        if (!res.ok) {
          logger.warn(
            `[storefront-revalidate] ${url} answered ${res.status} for tags ${tags.join(",")}`
          )
        }
      } catch (err) {
        logger.warn(
          `[storefront-revalidate] ${url} unreachable: ${(err as Error)?.message ?? err}`
        )
      } finally {
        clearTimeout(timer)
      }
    })
  )
}
