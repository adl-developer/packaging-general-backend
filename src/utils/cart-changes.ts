import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { refreshCartItemsWorkflow } from "@medusajs/medusa/core-flows"
import { syncMoqTiersForCart, syncPlatformFeeForCart } from "./cart-charges"
import { CART_ITEMS_REMOVED_KEY } from "./archive"
import {
  MOQ_TIERED_LINE_FLAG,
  parseMoqTiers,
  tieredUnitPrice,
  type MoqTier,
} from "./moq-tiers"

/**
 * "One or more products in your cart has changed." (client, 2026-10-02).
 *
 * ⚠ WHY THIS EXISTS: Medusa re-prices an existing cart line only when the
 * cart's REGION changes or a guest cart moves to a customer
 * (`refreshCartItemsWorkflow` with `force_refresh`). Every other cart update
 * leaves `unit_price` as it was when the item was added, so a customer whose
 * cart predates an admin price change kept the OLD price all the way through
 * payment (tiered products excepted: their sync re-reads the base price).
 *
 * The cart page asks for this check right after it renders. When a line's
 * price or weight no longer matches the product, the cart is brought up to
 * date (force-refresh, then tiers, then fee, the same order as checkout) and
 * the page shows the notice.
 *
 * Weight is not on a cart line, so the weight the customer last saw is kept in
 * line metadata under `CART_WEIGHT_SEEN_KEY`. A line without it is stamped
 * silently: the first look is a baseline, not a change.
 */

export const CART_WEIGHT_SEEN_KEY = "pg_weight_seen_g"

export type ChangeCheckLine = {
  id: string
  variant_id?: string | null
  product_id?: string | null
  quantity?: number | string | null
  unit_price?: number | string | null
  metadata?: Record<string, unknown> | null
}

export type CartChangePlan = {
  priceChanged: boolean
  weightChanged: boolean
  /** Lines whose recorded weight must be (re)written to the current one. */
  weightStamps: { itemId: string; weight: number }[]
}

const round2 = (n: number) => Math.round(n * 100) / 100

/**
 * Pure: decide what changed. A line whose variant price or weight can't be
 * read is skipped (fail toward NO notice rather than a false alarm), and the
 * platform fee line is never a product.
 */
export function planCartChanges(
  lines: ChangeCheckLine[],
  tiersByProduct: Map<string, MoqTier[]>,
  basePriceByVariant: Map<string, number>,
  weightByVariant: Map<string, number>
): CartChangePlan {
  let priceChanged = false
  let weightChanged = false
  const weightStamps: CartChangePlan["weightStamps"] = []

  for (const line of lines) {
    if (line.metadata?.pg_platform_fee) continue
    if (!line.variant_id || !line.product_id) continue

    const base = basePriceByVariant.get(line.variant_id)
    if (base !== undefined) {
      const tiers = tiersByProduct.get(line.product_id) ?? []
      const tiered = tiers.length > 0 || line.metadata?.[MOQ_TIERED_LINE_FLAG] === true
      const expected = tiered
        ? tieredUnitPrice(base, tiers, Number(line.quantity) || 0)
        : base
      if (round2(Number(line.unit_price) || 0) !== round2(expected)) {
        priceChanged = true
      }
    }

    const weight = weightByVariant.get(line.variant_id)
    if (weight !== undefined) {
      const seen = Number(line.metadata?.[CART_WEIGHT_SEEN_KEY])
      if (!Number.isFinite(seen)) {
        weightStamps.push({ itemId: line.id, weight })
      } else if (seen !== weight) {
        weightChanged = true
        weightStamps.push({ itemId: line.id, weight })
      }
    }
  }

  return { priceChanged, weightChanged, weightStamps }
}

/**
 * IO: check one cart and, when something changed, bring it up to date.
 * Returns null for an unknown cart; `changed` only for a price or weight
 * change the customer should be told about.
 */
export async function refreshCartIfChanged(
  scope: MedusaContainer,
  cartId: string
): Promise<{ changed: boolean } | null> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: carts } = await query.graph({
    entity: "cart",
    fields: [
      "id",
      "completed_at",
      "metadata",
      "items.id",
      "items.variant_id",
      "items.product_id",
      "items.quantity",
      "items.unit_price",
      "items.metadata",
    ],
    filters: { id: cartId },
  })
  const cart = carts[0] as
    | {
        id: string
        completed_at?: string | null
        metadata?: Record<string, unknown> | null
        items?: ChangeCheckLine[] | null
      }
    | undefined
  if (!cart) return null
  // A completed cart is an order: what it charged is history.
  if (cart.completed_at) return { changed: false }

  // Lines removed because their product/variant was ARCHIVED (2026-10-05,
  // `utils/archive.ts` sets the flag). Reported once, then cleared, so the
  // customer sees the "cart has changed" notice a single time — including
  // when the archive left the cart empty.
  const itemsRemoved = cart.metadata?.[CART_ITEMS_REMOVED_KEY] === true
  if (itemsRemoved) {
    await scope.resolve(Modules.CART).updateCarts(cart.id, {
      metadata: { ...(cart.metadata ?? {}), [CART_ITEMS_REMOVED_KEY]: false },
    })
  }

  const items = (cart.items ?? []).filter((i) => i.variant_id && i.product_id)
  if (!items.length) return { changed: itemsRemoved }

  const productIds = [...new Set(items.map((i) => i.product_id as string))]
  const variantIds = [...new Set(items.map((i) => i.variant_id as string))]
  const [{ data: products }, { data: variants }] = await Promise.all([
    query.graph({ entity: "product", fields: ["id", "metadata"], filters: { id: productIds } }),
    query.graph({
      entity: "variant",
      fields: ["id", "weight", "price_set.prices.amount", "price_set.prices.currency_code"],
      filters: { id: variantIds },
    }),
  ])

  const tiersByProduct = new Map<string, MoqTier[]>(
    (products as { id: string; metadata?: Record<string, unknown> | null }[]).map((p) => [
      p.id,
      parseMoqTiers(p.metadata?.tiers),
    ])
  )
  // Same price source as the tier sync (`syncMoqTiersForCart`): the variant's
  // flat GHS price. Valid while the store is single-region with no price lists.
  const basePriceByVariant = new Map<string, number>()
  const weightByVariant = new Map<string, number>()
  for (const v of variants as {
    id: string
    weight?: number | string | null
    price_set?: { prices?: { currency_code?: string | null; amount?: number | null }[] | null } | null
  }[]) {
    const prices = v.price_set?.prices ?? []
    const ghs = prices.find((p) => p?.currency_code === "ghs") ?? prices[0]
    const amount = Number(ghs?.amount)
    if (Number.isFinite(amount) && amount > 0) basePriceByVariant.set(v.id, amount)
    const grams = Number(v.weight)
    if (v.weight != null && Number.isFinite(grams)) weightByVariant.set(v.id, grams)
  }

  const plan = planCartChanges(items, tiersByProduct, basePriceByVariant, weightByVariant)
  const changed = plan.priceChanged || plan.weightChanged

  if (changed) {
    // Re-price every non-custom line from the current price set (and redo
    // delivery + taxes), then the tiers, then the fee: checkout's order.
    await refreshCartItemsWorkflow(scope).run({
      input: { cart_id: cart.id, force_refresh: true },
    })
    await syncMoqTiersForCart(scope, cart.id)
    await syncPlatformFeeForCart(scope, cart.id)
  }

  if (plan.weightStamps.length) {
    // Metadata only: the module service, not a cart workflow, so recording a
    // baseline doesn't re-run the whole cart refresh once per line. Re-read
    // first so the tier sync's flag written above survives.
    const cartService = scope.resolve(Modules.CART)
    const { data: fresh } = await query.graph({
      entity: "cart",
      fields: ["items.id", "items.metadata"],
      filters: { id: cart.id },
    })
    const metaById = new Map(
      ((fresh[0] as { items?: ChangeCheckLine[] | null } | undefined)?.items ?? []).map((i) => [
        i.id,
        i.metadata ?? {},
      ])
    )
    for (const stamp of plan.weightStamps) {
      await cartService.updateLineItems(stamp.itemId, {
        metadata: { ...(metaById.get(stamp.itemId) ?? {}), [CART_WEIGHT_SEEN_KEY]: stamp.weight },
      })
    }
  }

  return { changed: changed || itemsRemoved }
}
