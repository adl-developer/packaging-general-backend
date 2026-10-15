import {
  readBusinessHours,
  type BusinessHours,
} from "../../api/admin/pg/settings/site-content"
import { businessHoursLines } from "../../utils/business-hours-lines"

/**
 * The email footer's "Business Hours", read from Settings → Business Hours
 * (`store.metadata.pg_business_hours`) instead of being hard-coded.
 *
 * Templates render synchronously and know nothing about the store, so the
 * layout prints a DEFAULT inside markers and `EmailModuleService.send()` swaps
 * in these lines just before sending (`withBusinessHours` in templates/base).
 *
 * Fails toward the default footer: any read error keeps the last good lines,
 * or null (= leave the default) when nothing was ever read. An email is never
 * held up or dropped over its footer.
 */

type StoreQuery = {
  graph: (args: {
    entity: "store"
    fields: string[]
  }) => Promise<{ data: { metadata?: Record<string, unknown> | null }[] }>
}

export type BusinessHoursSource = {
  /** Current footer lines, or null to keep the template's default. */
  lines(): Promise<string[] | null>
  /** The admin just saved this week — serve it without waiting for the TTL. */
  prime(hours: BusinessHours): void
}

export function createBusinessHoursSource(
  resolveQuery: () => Promise<StoreQuery>,
  opts: { ttlMs?: number; now?: () => number } = {}
): BusinessHoursSource {
  const ttlMs = opts.ttlMs ?? 60_000
  const now = opts.now ?? Date.now
  let cached: { lines: string[]; at: number } | null = null

  return {
    async lines() {
      if (cached && now() - cached.at < ttlMs) return cached.lines
      try {
        const query = await resolveQuery()
        const { data } = await query.graph({
          entity: "store",
          fields: ["id", "metadata"],
        })
        const stored = readBusinessHours(data[0]?.metadata ?? null)
        cached = { lines: businessHoursLines(stored.hours), at: now() }
        return cached.lines
      } catch {
        return cached?.lines ?? null
      }
    },
    prime(hours) {
      cached = { lines: businessHoursLines(hours), at: now() }
    },
  }
}

/**
 * Process-wide source over the app container. `@medusajs/framework` is
 * imported lazily so unit tests that construct the email service never load
 * the whole framework (they just get the default footer).
 */
export const emailBusinessHours = createBusinessHoursSource(async () => {
  const [{ container }, { ContainerRegistrationKeys }] = await Promise.all([
    import("@medusajs/framework"),
    import("@medusajs/framework/utils"),
  ])
  return container.resolve(ContainerRegistrationKeys.QUERY) as unknown as StoreQuery
})
