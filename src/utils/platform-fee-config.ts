import {
  NO_PLATFORM_FEE,
  isPlatformFeeLine,
  readPlatformFee,
  type PlatformFee,
} from "../api/admin/pg/settings/platform-fee"
import { orderItemQuantity, orderItemUnitPrice } from "./order-items"

/**
 * The configured platform fee, read from the store it is saved on.
 *
 * ⚠ SINGLE SOURCE, same rule as `levy-config.ts`: the cart route that charges
 * the fee and the admin screen that sets it must read it the same way, or a
 * customer is charged a figure the portal isn't showing.
 *
 * Never throws. A store lookup that fails falls back to charging NOTHING —
 * the opposite direction to the levies' fallback, and deliberately so. A
 * missing levy split still has to itemise tax that WAS charged, so it falls
 * back to the statutory values. A missing fee config has charged nothing yet,
 * so the safe failure is to keep charging nothing rather than to guess a fee
 * onto someone's cart.
 */
export async function getPlatformFee(query: {
  graph: (cfg: Record<string, unknown>) => Promise<{ data: unknown[] }>
}): Promise<PlatformFee> {
  try {
    const { data } = await query.graph({
      entity: "store",
      fields: ["id", "metadata"],
    })
    const store = data[0] as { metadata?: Record<string, unknown> } | undefined
    return readPlatformFee(store?.metadata ?? null)
  } catch {
    return { ...NO_PLATFORM_FEE }
  }
}

type RawOrderItem = {
  quantity?: number | null
  unit_price?: number | null
  detail?: { quantity?: number | null; unit_price?: number | null } | null
  metadata?: Record<string, unknown> | null
}

/**
 * What the platform fee actually came to on a PLACED order — read off the
 * flagged line item, never recomputed.
 *
 * ⚠ Recomputing it from today's configuration would be wrong for every order
 * placed before the last settings change: the invoice would itemise a fee the
 * customer was never charged, and stop footing to the total. The order carries
 * what it was charged; this reads that.
 *
 * Returns 0 for the orders that predate the fee, which is every order with no
 * flagged line.
 */
export function orderPlatformFeeTotal(
  items: RawOrderItem[] | null | undefined
): number {
  const total = (items ?? [])
    .filter((i) => isPlatformFeeLine(i))
    .reduce(
      (sum, i) => sum + orderItemUnitPrice(i) * orderItemQuantity(i),
      0
    )
  return Math.round(total * 100) / 100
}

export { isPlatformFeeLine }
export type { PlatformFee }
