/**
 * How many placed orders used each promotion (2026-10-08).
 *
 * Why not Medusa's own `promotion.used`: Medusa only increments it for a
 * promotion that has a usage LIMIT (promotion-module `registerUsage` skips the
 * counter when `limit` is null). BLT30 has no limit, so the admin's Usage
 * column read "0 used" after real orders had used it.
 *
 * Counted from the order ↔ promotion link Medusa writes when a cart
 * completes. A cancelled order doesn't count (the customer didn't end up
 * buying with it); deleted orders never reach here (the query excludes them).
 */
export type OrderWithPromotions = {
  id: string
  status?: string | null
  promotions?: ({ id?: string | null } | null)[] | null
}

export function countOrdersByPromotion(
  orders: OrderWithPromotions[]
): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const order of orders) {
    if (order.status === "canceled") continue
    const seen = new Set<string>()
    for (const promo of order.promotions ?? []) {
      const id = promo?.id
      if (!id || seen.has(id)) continue
      seen.add(id)
      counts[id] = (counts[id] ?? 0) + 1
    }
  }
  return counts
}
