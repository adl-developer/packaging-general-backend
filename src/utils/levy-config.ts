import { readLevies, type Levies } from "../api/admin/pg/settings/levies"

/**
 * The configured Ghana levy split, read from the tax rate that actually
 * charges it.
 *
 * ⚠ THIS IS THE SINGLE SOURCE for every place that itemises tax. Three
 * consumers must agree or a customer sees two different invoices for one
 * order:
 *   1. the emailed invoice (`api/store/order-lookup/email/route.ts`),
 *   2. the on-screen invoice dialog, via `GET /store/order-lookup`,
 *   3. the admin's Platform Settings screen, which writes it.
 *
 * Before this existed, (1) and (2) each hard-coded 15/2.5/2.5 and the split
 * wasn't configurable, so they agreed by luck. It is configurable now, and
 * luck is not a mechanism.
 *
 * Never throws: an invoice must still render if the tax region is missing, so
 * a failure falls back to the statutory Act 1151 split — the same value the
 * hard-coded versions used.
 */
export async function getConfiguredLevies(query: {
  graph: (cfg: Record<string, unknown>) => Promise<{ data: unknown[] }>
}): Promise<Levies> {
  try {
    const { data } = await query.graph({
      entity: "tax_region",
      fields: ["id", "tax_rates.is_default", "tax_rates.metadata"],
      filters: { country_code: "gh" },
    })
    const rates = (data[0] as { tax_rates?: unknown } | undefined)?.tax_rates
    const list = (Array.isArray(rates) ? rates : []).filter(
      (r): r is { is_default?: boolean; metadata?: Record<string, unknown> } =>
        !!r && typeof r === "object"
    )
    const rate = list.find((r) => r.is_default) ?? list[0]
    return readLevies(rate?.metadata ?? null)
  } catch {
    return readLevies(null)
  }
}

export type { Levies }
