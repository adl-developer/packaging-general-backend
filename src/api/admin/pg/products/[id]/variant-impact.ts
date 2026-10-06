import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"

/**
 * What deleting a set of variants would actually destroy.
 *
 * ⚠ THIS HAS NO EQUIVALENT IN MEDUSA'S OWN ADMIN, deliberately.
 *
 * Medusa's dashboard asks "Are you sure you want to delete this variant? This
 * action cannot be undone." and nothing else — no stock, no reservations, no
 * carts. `deleteProductVariantsWorkflow` then deletes the variant's inventory
 * item along with its stocked quantity, and never looks at reservations at
 * all. That is survivable for a shop whose operator also runs the warehouse.
 * It is not survivable here: removing an option value re-shapes the whole
 * variant matrix, so one careless edit can destroy a dozen variants' stock in
 * a single save, and the operator sees only the option value they typed.
 *
 * The split between "refuse" and "make them confirm" is deliberate:
 *
 *   RESERVATIONS and LIVE CART LINES are OTHER PEOPLE'S CLAIMS. A customer
 *   with the variant in their cart and a staff hold against a picked order are
 *   both invisible from the product form, and neither is the operator's to
 *   write off from a screen that never mentions them. Those are blockers.
 *
 *   STOCKED QUANTITY is the operator's own. Retiring a product line means
 *   writing off its remaining stock, and refusing that outright would leave no
 *   way to do it. So it is allowed — but only behind an explicit confirmation
 *   that states the number.
 *
 * Same shape as the money path in `orders/[id]/cancel`: the thing that belongs
 * to someone else fails closed, the thing that belongs to the operator is
 * theirs to confirm.
 */

/**
 * Client rule 2026-10-02: a variant that has EVER been ordered (any order,
 * cancelled and delivered included) or sits in an OPEN cart cannot be
 * deleted or structurally edited (option values, SKU). Price, weight and
 * stock stay editable: orders snapshot their price, and best-sellers must
 * still be repriced and restocked. Deleting the whole product follows the
 * same rule. One fixed sentence, the client's wording.
 */
export const VARIANT_IN_USE_MESSAGE =
  "This product has been ordered or is currently in a customer's cart. Please create a new one to accommodate your changes."

/** Matched variants whose submitted SKU differs from the stored one. A SKU
 *  change on an ordered or carted variant is a structural edit (rule above). */
export function skuChangedIds(
  updates: { id: string; sku: string }[],
  storedSkuById: Record<string, string | null | undefined>
): string[] {
  return updates
    .filter((u) => (u.sku ?? "").trim() !== (storedSkuById[u.id] ?? "").trim())
    .map((u) => u.id)
}

export type VariantImpact = {
  /** "Clear / 24mm" — how the portal labels the row. */
  label: string
  variant_id: string | null
  sku: string | null
  /** Units currently in stock across all locations. */
  stocked_quantity: number
  /** Units held by reservations (staff holds and picked orders). */
  reserved_quantity: number
  reservation_count: number
  /** Line items in carts that have NOT been completed into an order. */
  cart_line_count: number
  cart_quantity: number
  /** Order lines (any order, any status) that bought this variant. */
  order_line_count: number
}

export type ImpactReport = {
  removed: VariantImpact[]
  /** Reasons the save must be refused outright, whatever the operator says. */
  blockers: string[]
  /** True when nothing blocks it but stock would be destroyed. */
  requires_confirmation: boolean
  /** Total units of stock that would be written off. */
  stock_at_risk: number
}

/**
 * Pure half — decides refuse / confirm / proceed from resolved figures.
 * Separated from the IO so the rule is testable without a container, the same
 * way `planRefund` and `checkOrderCancelAllowed` are.
 */
export function summariseImpact(removed: VariantImpact[]): ImpactReport {
  const blockers: string[] = []

  // Ordered or in an open cart: the client's single sentence, said once and
  // first, whatever else is also wrong with the save.
  if (
    removed.some(
      (item) => item.variant_id && (item.cart_line_count > 0 || item.order_line_count > 0)
    )
  ) {
    blockers.push(VARIANT_IN_USE_MESSAGE)
  }

  for (const item of removed) {
    // An unresolvable variant is NOT "nothing to delete" — it is a removal we
    // cannot perform safely, because we cannot look up what it holds either.
    if (!item.variant_id) {
      blockers.push(
        `"${item.label}" could not be matched to a stored variant, so what removing it would destroy is unknown. Reload the product and try again.`
      )
      continue
    }
    if (item.reservation_count > 0) {
      blockers.push(
        `"${item.label}" has ${item.reservation_count} open ${item.reservation_count === 1 ? "reservation" : "reservations"} holding ${item.reserved_quantity} ${item.reserved_quantity === 1 ? "unit" : "units"}. Release ${item.reservation_count === 1 ? "it" : "them"} on the Reservations screen first.`
      )
    }
  }

  const stockAtRisk = removed.reduce(
    (sum, item) => sum + Math.max(0, item.stocked_quantity),
    0
  )

  return {
    removed,
    blockers,
    // Only meaningful when nothing blocks — a blocked save is never offered a
    // confirmation, because confirming it would still be refused.
    requires_confirmation: blockers.length === 0 && stockAtRisk > 0,
    stock_at_risk: stockAtRisk,
  }
}

type PendingRemoval = { id?: string; label: string }

/**
 * IO half — resolve stock, reservations and live cart lines for each variant
 * about to be deleted.
 *
 * ⚠ Reservations are read through the INVENTORY module and carts through the
 * CART module, NOT through `query.graph`. Both are joined by ids this function
 * looks up itself, because there is no single graph path from a variant to
 * "who is holding it" — the same reason `reservations/route.ts` scans orders
 * downward rather than walking a line item upward.
 */
export async function resolveVariantImpact(
  container: MedusaContainer,
  removals: PendingRemoval[]
): Promise<ImpactReport> {
  if (!removals.length) {
    return summariseImpact([])
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const variantIds = removals
    .map((r) => r.id)
    .filter((id): id is string => Boolean(id))

  // ── variant → sku + inventory items ──────────────────────────────────────
  const bySku = new Map<string, string | null>()
  const inventoryIdsByVariant = new Map<string, string[]>()
  if (variantIds.length) {
    const { data: variants } = await query.graph({
      entity: "variant",
      fields: ["id", "sku", "inventory.id"],
      filters: { id: variantIds },
    })
    for (const v of variants as {
      id: string
      sku?: string | null
      inventory?: { id?: string }[] | null
    }[]) {
      bySku.set(v.id, v.sku ?? null)
      inventoryIdsByVariant.set(
        v.id,
        (v.inventory ?? [])
          .map((i) => i?.id)
          .filter((id): id is string => Boolean(id))
      )
    }
  }

  const allInventoryIds = [...inventoryIdsByVariant.values()].flat()

  // ── stocked + reserved, per inventory item ───────────────────────────────
  const stockedByItem = new Map<string, number>()
  const reservedByItem = new Map<string, number>()
  const reservationCountByItem = new Map<string, number>()

  if (allInventoryIds.length) {
    const { data: levels } = await query.graph({
      entity: "inventory_level",
      fields: [
        "inventory_item_id",
        "stocked_quantity",
        "reserved_quantity",
      ],
      filters: { inventory_item_id: allInventoryIds },
    })
    for (const level of levels as {
      inventory_item_id?: string
      stocked_quantity?: number | string | null
      reserved_quantity?: number | string | null
    }[]) {
      const id = level.inventory_item_id
      if (!id) continue
      stockedByItem.set(
        id,
        (stockedByItem.get(id) ?? 0) + Number(level.stocked_quantity ?? 0)
      )
      reservedByItem.set(
        id,
        (reservedByItem.get(id) ?? 0) + Number(level.reserved_quantity ?? 0)
      )
    }

    // Reservation ROWS, counted separately from `reserved_quantity`: the level
    // figure can lag or net out, and the operator needs to be told how many
    // holds to go and release, not just how many units.
    //
    // ⚠ No `withDeleted` — closed reservations are soft-deleted (see the
    // reservations aggregate), and a closed hold is not a blocker.
    const inventory = container.resolve(Modules.INVENTORY)
    const reservations = await inventory.listReservationItems(
      { inventory_item_id: allInventoryIds },
      { take: 1000 }
    )
    for (const r of reservations as {
      inventory_item_id?: string
      quantity?: number | string | null
    }[]) {
      const id = r.inventory_item_id
      if (!id) continue
      reservationCountByItem.set(id, (reservationCountByItem.get(id) ?? 0) + 1)
    }
  }

  // ── open-cart lines and order lines, per variant ─────────────────────────
  const usage = await variantUsage(container, variantIds)

  const impacts: VariantImpact[] = removals.map((removal) => {
    const id = removal.id ?? null
    const inventoryIds = id ? (inventoryIdsByVariant.get(id) ?? []) : []
    const carts = id ? usage.get(id) : undefined
    return {
      label: removal.label,
      variant_id: id,
      sku: id ? (bySku.get(id) ?? null) : null,
      stocked_quantity: inventoryIds.reduce(
        (sum, itemId) => sum + (stockedByItem.get(itemId) ?? 0),
        0
      ),
      reserved_quantity: inventoryIds.reduce(
        (sum, itemId) => sum + (reservedByItem.get(itemId) ?? 0),
        0
      ),
      reservation_count: inventoryIds.reduce(
        (sum, itemId) => sum + (reservationCountByItem.get(itemId) ?? 0),
        0
      ),
      cart_line_count: carts?.cartLines ?? 0,
      cart_quantity: carts?.cartQty ?? 0,
      order_line_count: carts?.orderLines ?? 0,
    }
  })

  return summariseImpact(impacts)
}

type VariantUsage = { cartLines: number; cartQty: number; orderLines: number }

/**
 * Per variant: lines in OPEN carts and lines in ANY order (client rule
 * 2026-10-02: "any order ever", cancelled and delivered included).
 *
 * Carts come from the CART module and orders from the ORDER module, not
 * `query.graph`: there is no graph path from a variant to "who holds it".
 */
async function variantUsage(
  container: MedusaContainer,
  variantIds: string[]
): Promise<Map<string, VariantUsage>> {
  const usage = new Map<string, VariantUsage>()
  if (!variantIds.length) return usage
  const bump = (id: string, patch: Partial<VariantUsage>) => {
    const prev = usage.get(id) ?? { cartLines: 0, cartQty: 0, orderLines: 0 }
    usage.set(id, {
      cartLines: prev.cartLines + (patch.cartLines ?? 0),
      cartQty: prev.cartQty + (patch.cartQty ?? 0),
      orderLines: prev.orderLines + (patch.orderLines ?? 0),
    })
  }

  const cartService = container.resolve(Modules.CART)
  const orderService = container.resolve(Modules.ORDER)
  const [cartLines, orderLines] = await Promise.all([
    cartService.listLineItems({ variant_id: variantIds }, { take: 1000 }),
    orderService.listOrderLineItems(
      { variant_id: variantIds },
      { select: ["id", "variant_id"], take: 1000 }
    ),
  ])

  for (const line of orderLines as { variant_id?: string | null }[]) {
    if (line.variant_id) bump(line.variant_id, { orderLines: 1 })
  }

  // A COMPLETED cart is an order (counted above), not a live claim. Only
  // carts still open count as "in a customer's cart".
  const cartIds = [
    ...new Set(
      (cartLines as { cart_id?: string }[])
        .map((l) => l.cart_id)
        .filter((id): id is string => Boolean(id))
    ),
  ]
  const openCartIds = new Set<string>()
  if (cartIds.length) {
    const carts = await cartService.listCarts({ id: cartIds }, { take: 1000 })
    for (const c of carts as { id?: string; completed_at?: unknown }[]) {
      if (c.id && !c.completed_at) openCartIds.add(c.id)
    }
  }
  for (const line of cartLines as {
    cart_id?: string
    variant_id?: string
    quantity?: number | string | null
  }[]) {
    if (!line.variant_id || !line.cart_id || !openCartIds.has(line.cart_id)) continue
    bump(line.variant_id, { cartLines: 1, cartQty: Number(line.quantity ?? 0) })
  }
  return usage
}

/** Why a product delete was refused (2026-10-06). The portal replaces it with
 *  its "Archive instead?" offer; this is the fallback wording. */
export const PRODUCT_ORDERED_MESSAGE =
  "This product has been ordered by a customer already, so it can't be deleted. Archive it instead."

/** The subset of `variantIds` that has EVER been ordered (any order status).
 *  Product delete is blocked only by this since 2026-10-06 — being in an open
 *  cart no longer blocks it (the delete route clears those carts). */
export async function orderedVariantIds(
  container: MedusaContainer,
  variantIds: string[]
): Promise<string[]> {
  const usage = await variantUsage(container, variantIds)
  return variantIds.filter((id) => (usage.get(id)?.orderLines ?? 0) > 0)
}

/** The subset of `variantIds` that has been ordered (ever) or sits in an open
 *  cart: these may not be deleted or structurally edited. */
export async function inUseVariantIds(
  container: MedusaContainer,
  variantIds: string[]
): Promise<string[]> {
  const usage = await variantUsage(container, variantIds)
  return variantIds.filter((id) => {
    const u = usage.get(id)
    return Boolean(u && (u.cartLines > 0 || u.orderLines > 0))
  })
}
