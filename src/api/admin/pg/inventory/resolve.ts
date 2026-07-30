import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"

/**
 * Every mutation route is keyed by VARIANT id, because that is what the UI
 * holds — but stock and thresholds live on the variant's INVENTORY ITEM. These
 * helpers do that hop so no route repeats it and the admin app never has to
 * know inventory item ids exist.
 */

/** `undefined` means the payload was invalid; `null` means "clear it". */
export function parseThreshold(
  body: Record<string, unknown>
): number | null | undefined {
  if (!("threshold" in body)) return undefined
  const raw = body.threshold
  if (raw === null) return null
  if (typeof raw === "string" && raw.trim() === "") return null

  const n = typeof raw === "string" ? Number(raw) : raw
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return undefined
  return n
}

export async function resolveVariantInventory(
  scope: MedusaContainer,
  variantId: string
): Promise<{ inventoryItemId: string; locationId: string }> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: [
      "id",
      "inventory.id",
      "inventory.location_levels.location_id",
    ],
    filters: { id: variantId },
  })

  const item = (variants?.[0] as { inventory?: { id: string; location_levels?: { location_id: string }[] }[] } | undefined)
    ?.inventory?.[0]
  if (!item) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Variant ${variantId} has no inventory item — it is not stock-managed.`
    )
  }

  // Prefer the location the item already has a level at; fall back to the
  // store's single stock location so a brand-new item can still be stocked.
  let locationId = item.location_levels?.[0]?.location_id
  if (!locationId) {
    const { data: locations } = await query.graph({
      entity: "stock_location",
      fields: ["id"],
      pagination: { skip: 0, take: 1 },
    })
    locationId = (locations?.[0] as { id?: string } | undefined)?.id
  }
  if (!locationId) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      "No stock location exists — seed the store before managing inventory."
    )
  }

  return { inventoryItemId: item.id, locationId }
}

export async function resolveProductVariantIds(
  scope: MedusaContainer,
  productId: string
): Promise<string[]> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "variants.id"],
    filters: { id: productId },
  })
  const variants = (products?.[0] as { variants?: { id: string }[] } | undefined)?.variants
  return (variants ?? []).map((v) => v.id)
}

/** Merge-write the threshold onto inventory_item.metadata, preserving siblings
 *  (notably `low_stock_alerted_at`, which the alert job owns). */
export async function setThreshold(
  scope: MedusaContainer,
  inventoryItemId: string,
  threshold: number | null
): Promise<void> {
  const inventory = scope.resolve(Modules.INVENTORY)
  const existing = await inventory.retrieveInventoryItem(inventoryItemId)
  const metadata = { ...(existing.metadata ?? {}) } as Record<string, unknown>

  if (threshold === null) {
    delete metadata.low_stock_threshold
    // A cleared threshold can never be "in alert", so drop any stale stamp.
    delete metadata.low_stock_alerted_at
  } else {
    metadata.low_stock_threshold = threshold
  }

  await inventory.updateInventoryItems([{ id: inventoryItemId, metadata }])
}
