import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { createInventoryLevelsWorkflow } from "@medusajs/medusa/core-flows"
import {
  type Actor,
  adjustStock,
  recordMovements,
} from "../../../../utils/stock-ledger"
import {
  VariantNotStockManagedError,
  resolveVariantInventory,
} from "../inventory/resolve"

/**
 * Stock writes the product form makes, both recorded in the stock history.
 *
 * - CREATE: a new variant gets a level at its OPENING stock (`seedStockLevels`).
 * - EDIT:   an existing variant's stock only ever changes BY an amount
 *           (`adjustVariantStock`). Until 2026-10-15 the form SET a total here,
 *           and opening figures typed in after sales had been deducted erased
 *           those sales.
 *
 * Both are I/O around the inventory module; the pure decisions (which rows,
 * what a missing value means, stale detection) live in `product-form.ts`.
 */

/**
 * Levels at the Accra warehouse for variants that were JUST CREATED, each at
 * the quantity the form gave it (0 when omitted — see `stockBySku`), recorded
 * as "opening" in the stock history.
 *
 * Without a level row a variant has no inventory record at all and the
 * Inventory screen simply omits it — indistinguishable from the product
 * having failed to save. Best-effort: a product that exists with no levels is
 * recoverable from that screen, a 500 after the product was created is not.
 */
export async function seedStockLevels(
  scope: MedusaContainer,
  variants: { id?: string; sku?: string | null }[],
  stockBySku: Map<string, number>,
  actor?: Actor | null
): Promise<void> {
  try {
    const query = scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data: locations } = await query.graph({
      entity: "stock_location",
      fields: ["id", "name"],
      filters: { name: "Accra Warehouse" },
    })
    const location = locations[0]
    const skus = variants.map((v) => v.sku).filter((s): s is string => !!s)
    if (!location || !skus.length) return

    const { data: items } = await query.graph({
      entity: "inventory_item",
      fields: ["id", "sku"],
      filters: { sku: skus },
    })
    if (!items.length) return

    const levels = items.map((i) => ({
      inventory_item_id: i.id,
      location_id: location.id,
      stocked_quantity: stockBySku.get(i.sku ?? "") ?? 0,
    }))
    await createInventoryLevelsWorkflow(scope).run({
      input: { inventory_levels: levels },
    })
    await recordMovements(
      scope,
      levels.map((l, n) => ({
        inventory_item_id: l.inventory_item_id,
        location_id: l.location_id,
        sku: items[n].sku ?? null,
        kind: "opening" as const,
        change: l.stocked_quantity,
        stocked_after: l.stocked_quantity,
        note: "Opening stock (product form)",
        actor_id: actor?.id ?? null,
        actor_name: actor?.name ?? null,
      }))
    )
  } catch (e) {
    const logger = scope.resolve(ContainerRegistrationKeys.LOGGER)
    logger.warn(
      `Product saved but inventory levels were not: ${
        e instanceof Error ? e.message : String(e)
      }`
    )
  }
}

/**
 * Change an EXISTING variant's stock BY `delta` (signed), refusing with
 * StaleStockError if the level is no longer `seen` - the figure the page
 * showed. Relative and atomic, floored at zero, recorded in the history.
 *
 * A variant with no inventory item is skipped, not failed: the form never
 * prefilled it, so a change for it can only be deploy skew or a stale form.
 */
export async function adjustVariantStock(
  scope: MedusaContainer,
  variantId: string,
  delta: number,
  seen: number,
  actor?: Actor | null
): Promise<void> {
  let target: { inventoryItemId: string; locationId: string; sku: string | null }
  try {
    target = await resolveVariantInventory(scope, variantId)
  } catch (e) {
    if (e instanceof VariantNotStockManagedError) return
    throw e
  }
  await adjustStock(scope, {
    inventoryItemId: target.inventoryItemId,
    locationId: target.locationId,
    delta,
    expectedBefore: seen,
    kind: "adjustment",
    note: "Product page",
    actor: actor ?? null,
    sku: target.sku,
  })
}
