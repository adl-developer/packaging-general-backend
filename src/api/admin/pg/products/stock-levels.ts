import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createInventoryLevelsWorkflow } from "@medusajs/medusa/core-flows"
import {
  VariantNotStockManagedError,
  resolveVariantInventory,
} from "../inventory/resolve"

/**
 * Stock writes the product form makes. The form carries an optional `stock`
 * per variant (see `VariantInputV2.stock`); Medusa has no such variant field,
 * so it is written here to the variant's inventory LEVEL at the warehouse —
 * the same `stocked_quantity` the Inventory screen shows and adjusts.
 *
 * Both helpers are I/O around the inventory module and are exercised against
 * a running backend, not unit-tested; the pure decisions (which rows changed,
 * what a missing value means) live in `product-form.ts` and are.
 */

/**
 * Levels at the Accra warehouse for variants that were JUST CREATED, each at
 * the quantity the form gave it (0 when omitted — see `stockBySku`).
 *
 * Without a level row a variant has no inventory record at all and the
 * Inventory screen simply omits it — indistinguishable from the product
 * having failed to save. Best-effort: a product that exists with no levels is
 * recoverable from that screen, a 500 after the product was created is not.
 */
export async function seedStockLevels(
  scope: MedusaContainer,
  variants: { id?: string; sku?: string | null }[],
  stockBySku: Map<string, number>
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

    await createInventoryLevelsWorkflow(scope).run({
      input: {
        inventory_levels: items.map((i) => ({
          inventory_item_id: i.id,
          location_id: location.id,
          stocked_quantity: stockBySku.get(i.sku ?? "") ?? 0,
        })),
      },
    })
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
 * Set an EXISTING variant's stocked quantity to an absolute figure.
 *
 * ⚠ NOT ATOMIC, same caveat as the Inventory screen's delta route: Medusa
 * exposes no increment, so this reads the level then writes it. The form only
 * asks for this on rows whose value CHANGED since it opened (`stockWrites`),
 * which keeps an untouched row from clobbering an adjustment made on the
 * Inventory screen meanwhile.
 *
 * A variant with no inventory item is skipped, not failed: the form never
 * prefilled it (its `stock` came back undefined), so a value for it can only
 * be deploy skew or a stale form.
 */
export async function setVariantStock(
  scope: MedusaContainer,
  variantId: string,
  stock: number
): Promise<void> {
  let target: { inventoryItemId: string; locationId: string }
  try {
    target = await resolveVariantInventory(scope, variantId)
  } catch (e) {
    if (e instanceof VariantNotStockManagedError) return
    throw e
  }
  const inventory = scope.resolve(Modules.INVENTORY)
  const levels = await inventory.listInventoryLevels({
    inventory_item_id: target.inventoryItemId,
    location_id: target.locationId,
  })
  const level = levels?.[0]
  if (!level) {
    await inventory.createInventoryLevels([
      {
        inventory_item_id: target.inventoryItemId,
        location_id: target.locationId,
        stocked_quantity: stock,
      },
    ])
    return
  }
  await inventory.updateInventoryLevels([
    {
      id: level.id,
      inventory_item_id: target.inventoryItemId,
      location_id: target.locationId,
      stocked_quantity: stock,
    },
  ])
}
