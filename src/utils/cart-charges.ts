import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  addToCartWorkflow,
  deleteLineItemsWorkflow,
  updateLineItemInCartWorkflow,
} from "@medusajs/medusa/core-flows"
import {
  PLATFORM_FEE_ITEM_FLAG,
  PLATFORM_FEE_TITLE,
  computePlatformFee,
  goodsDiscountTotal,
  isPlatformFeeLine,
  platformFeeBase,
  type PlatformFee,
} from "../api/admin/pg/settings/platform-fee"
import { getPlatformFee } from "./platform-fee-config"
import {
  MOQ_TIERED_LINE_FLAG,
  parseMoqTiers,
  planTierRepricing,
  type MoqTier,
  type TierableLine,
} from "./moq-tiers"

/**
 * The two server-computed cart charges — MOQ tier prices and the platform
 * fee — as reusable sync operations. Each is idempotent and reports `changed`
 * so callers re-read the cart only when a line actually moved. They are
 * exposed twice over HTTP: individually (`POST /store/carts/:id/moq-tiers`,
 * `POST /store/carts/:id/platform-fee` — kept for deploy skew) and together
 * in the order that matters (`POST /store/carts/:id/sync`).
 *
 * ⚠ TIERS FIRST, FEE SECOND. The fee's base is `unit_price × quantity` over
 * the goods lines, so it must be computed from the tier-adjusted prices; the
 * fee sync recomputes from whatever prices it finds, so running it second
 * always leaves the cart consistent.
 *
 * ⚠⚠ THE MONEY GUARANTEE IS THE CALL SITE, NOT THESE FUNCTIONS. Paystack is
 * handed an amount when the payment session is INITIATED and nothing after
 * that changes what the customer pays, so the storefront runs both syncs
 * immediately before `initiatePaymentSession`. There is deliberately no
 * cart-completion guard: refusing to complete a cart whose fee line is stale
 * would turn any arithmetic slip here into an order that fails AFTER the
 * customer paid. Under-collecting a small fee is recoverable; that is not.
 */

const round2 = (n: number): number => Math.round(n * 100) / 100

type FeeCartLine = {
  id: string
  unit_price?: number | string | null
  quantity?: number | string | null
  metadata?: Record<string, unknown> | null
}

export type PlatformFeeSyncResult = PlatformFee & {
  amount: number
  /** True when the fee line was added, re-priced or removed by this call. */
  changed: boolean
}

/**
 * Bring the cart's platform-fee line into agreement with the configured fee.
 * Returns null when the cart does not exist.
 *
 * Medusa has no order-level fee — the only thing it charges besides tax and
 * shipping is a line item — so the fee IS a line item: custom-priced, flagged
 * in its own metadata, re-derived from scratch on every call.
 */
export async function syncPlatformFeeForCart(
  scope: MedusaContainer,
  cartId: string
): Promise<PlatformFeeSyncResult | null> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY)

  const [fee, { data: carts }] = await Promise.all([
    getPlatformFee(query),
    query.graph({
      entity: "cart",
      fields: [
        "id",
        "completed_at",
        "discount_total",
        "shipping_discount_total",
        "items.id",
        "items.unit_price",
        "items.quantity",
        "items.metadata",
      ],
      filters: { id: cartId },
    }),
  ])

  const cart = carts[0] as
    | {
        id: string
        completed_at?: string | null
        discount_total?: number | null
        shipping_discount_total?: number | null
        items?: FeeCartLine[] | null
      }
    | undefined

  if (!cart) return null

  const items = cart.items ?? []
  const existing = items.find((i) => isPlatformFeeLine(i))

  // A completed cart is an order. Its lines are frozen and re-pricing one
  // would rewrite what a customer already paid.
  if (cart.completed_at) {
    return {
      ...fee,
      amount: existing ? round2(Number(existing.unit_price) || 0) : 0,
      changed: false,
    }
  }

  const base = platformFeeBase(
    items,
    goodsDiscountTotal(cart.discount_total, cart.shipping_discount_total)
  )
  const amount = computePlatformFee(base, fee)

  if (amount <= 0) {
    // No fee configured, or nothing to charge one on. The line must be REMOVED
    // rather than zeroed — a "Platform Fee GH₵0.00" row reads as a charge that
    // failed to calculate.
    if (existing) {
      await deleteLineItemsWorkflow(scope).run({
        input: { cart_id: cart.id, ids: [existing.id] },
      })
    }
    return { ...fee, amount: 0, changed: !!existing }
  }

  let changed = false
  if (!existing) {
    await addToCartWorkflow(scope).run({
      input: {
        cart_id: cart.id,
        items: [
          {
            title: PLATFORM_FEE_TITLE,
            quantity: 1,
            // Passing `unit_price` is what makes Medusa mark the line
            // `is_custom_price`, which is in turn what stops its repricing
            // pass — which has no variant to price this from — blanking it.
            unit_price: amount,
            // Not a good: nothing to ship, and a promotion must not discount
            // the fee (the fee is already computed on the DISCOUNTED base, so
            // discounting it again would apply the promotion twice).
            requires_shipping: false,
            is_discountable: false,
            metadata: { [PLATFORM_FEE_ITEM_FLAG]: true },
          },
        ],
      },
    })
    changed = true
  } else if (round2(Number(existing.unit_price) || 0) !== amount) {
    await updateLineItemInCartWorkflow(scope).run({
      input: {
        cart_id: cart.id,
        item_id: existing.id,
        update: { unit_price: amount },
      },
    })
    changed = true
  }

  return { ...fee, amount, changed }
}

type TierCartLine = TierableLine & { quantity?: number | string | null }

export type MoqTiersSyncResult = { changed: boolean }

/**
 * Bring each goods line's unit price into agreement with its product's MOQ
 * tiers (`product.metadata.tiers`). Returns null when the cart does not exist.
 *
 * Base prices are read from the variant's flat GHS price (`price_set`), the
 * same source `product-form.ts` round-trips — NOT from the line, which may
 * already carry a tier price. This store is single-region flat-GHS with no
 * price lists, which is what makes that read equal to Medusa's own calculated
 * price; if price lists ever arrive, this must switch to a calculated-price
 * query. Setting `unit_price` marks the line `is_custom_price`, which stops
 * Medusa's own repricing pass from undoing it; lines are flagged
 * `pg_moq_tiered` so a product whose tiers are later REMOVED gets its cart
 * lines walked back to base — unflagged lines are never touched.
 */
export async function syncMoqTiersForCart(
  scope: MedusaContainer,
  cartId: string
): Promise<MoqTiersSyncResult | null> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data: carts } = await query.graph({
    entity: "cart",
    fields: [
      "id",
      "completed_at",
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
    | { id: string; completed_at?: string | null; items?: TierCartLine[] | null }
    | undefined

  if (!cart) return null

  // A completed cart is an order; its lines record what was actually charged.
  if (cart.completed_at) return { changed: false }

  const items = (cart.items ?? []).filter((i) => i.variant_id && i.product_id)
  if (!items.length) return { changed: false }

  const productIds = [...new Set(items.map((i) => i.product_id as string))]
  const variantIds = [...new Set(items.map((i) => i.variant_id as string))]

  const [{ data: products }, { data: variants }] = await Promise.all([
    query.graph({
      entity: "product",
      fields: ["id", "metadata"],
      filters: { id: productIds },
    }),
    query.graph({
      entity: "variant",
      fields: ["id", "price_set.prices.amount", "price_set.prices.currency_code"],
      filters: { id: variantIds },
    }),
  ])

  const tiersByProduct = new Map<string, MoqTier[]>(
    (products as { id: string; metadata?: Record<string, unknown> | null }[]).map(
      (p) => [p.id, parseMoqTiers(p.metadata?.tiers)]
    )
  )

  const basePriceByVariant = new Map<string, number>()
  for (const v of variants as {
    id: string
    price_set?: {
      prices?: { currency_code?: string | null; amount?: number | null }[] | null
    } | null
  }[]) {
    const prices = v.price_set?.prices ?? []
    const ghs = prices.find((p) => p?.currency_code === "ghs") ?? prices[0]
    const amount = Number(ghs?.amount)
    // A variant with no resolvable price is left OUT of the map, which makes
    // the planner skip its line — fail toward the price already charged.
    if (Number.isFinite(amount) && amount > 0) {
      basePriceByVariant.set(v.id, amount)
    }
  }

  const plan = planTierRepricing(items, tiersByProduct, basePriceByVariant)

  // Sequential on purpose: Medusa locks the cart per mutation, so parallel
  // updates would just contend (see the storefront's drainQty for the same
  // rule).
  for (const update of plan) {
    const line = items.find((i) => i.id === update.itemId)
    await updateLineItemInCartWorkflow(scope).run({
      input: {
        cart_id: cart.id,
        item_id: update.itemId,
        update: {
          unit_price: update.unitPrice,
          // The FULL metadata object, not a patch — whatever the merge
          // semantics, the line's own keys (`notes`) must survive.
          metadata: {
            ...(line?.metadata ?? {}),
            [MOQ_TIERED_LINE_FLAG]: update.tiered,
          },
        },
      },
    })
  }

  return { changed: plan.length > 0 }
}
