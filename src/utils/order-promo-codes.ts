import type { GraphQuery } from "./pickup-options"

/**
 * The promo code(s) applied to an order — "LAUNCH10", or "A, B" — for the
 * charge breakdown's "Discount (…)" label, so every order document names the
 * code the way checkout did. Null when no code was used.
 *
 * ⚠ A SEPARATE query on purpose: selecting `items.adjustments.*` on a query
 * that also reads totals loads the adjustments with only those columns, and
 * Medusa's totals decorator then computes the discount off the partial rows.
 * Never fold this into a totals query.
 *
 * Never throws — a missing label must not break an email or a receipt.
 */
export async function loadOrderPromoCodes(
  query: GraphQuery,
  orderId: string
): Promise<string | null> {
  try {
    const { data } = await query.graph({
      entity: "order",
      filters: { id: orderId },
      fields: ["id", "items.adjustments.code"],
    })
    return promoCodesOf(data?.[0]?.items)
  } catch {
    return null
  }
}

/** Distinct adjustment codes across the lines, in first-seen order. */
export function promoCodesOf(
  items: { adjustments?: { code?: string | null }[] | null }[] | null | undefined
): string | null {
  const codes: string[] = []
  for (const item of items ?? []) {
    for (const adj of item?.adjustments ?? []) {
      const code = adj?.code?.trim()
      if (code && !codes.includes(code)) codes.push(code)
    }
  }
  return codes.length ? codes.join(", ") : null
}
