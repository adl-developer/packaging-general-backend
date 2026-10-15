import type { MedusaContainer } from "@medusajs/framework/types"
import type { MedusaResponse } from "@medusajs/framework/http"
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

const INVALID_THRESHOLD_MESSAGE =
  "threshold must be a whole number of 0 or more, or null to clear it."

/**
 * Shared front door for both threshold routes: parses the body and, if it's
 * invalid, writes the 400 itself and returns `undefined` as the "stop here"
 * signal. Keeps the validation rule AND its wording in exactly one place —
 * previously both routes duplicated the same `if (threshold === undefined)`
 * block and message string verbatim.
 *
 * Callers must treat `undefined` as "already responded, just return".
 */
export function parseThresholdOrRespond(
  body: Record<string, unknown>,
  res: MedusaResponse
): number | null | undefined {
  const threshold = parseThreshold(body)
  if (threshold === undefined) {
    res.status(400).json({ message: INVALID_THRESHOLD_MESSAGE })
  }
  return threshold
}

/**
 * Thrown only when a variant has no inventory item — i.e. it is genuinely not
 * stock-managed (e.g. a print-setup service product). Kept as its own class,
 * distinct from other NOT_FOUND cases below (a store with no stock location
 * at all is a real misconfiguration), so the bulk product route can catch
 * and skip exactly this one case with `instanceof` rather than swallowing
 * every NOT_FOUND indiscriminately.
 */
export class VariantNotStockManagedError extends MedusaError {
  constructor(variantId: string) {
    super(
      MedusaError.Types.NOT_FOUND,
      `Variant ${variantId} has no inventory item, so it is not stock-managed.`
    )
    this.name = "VariantNotStockManagedError"
  }
}

export async function resolveVariantInventory(
  scope: MedusaContainer,
  variantId: string
): Promise<{ inventoryItemId: string; locationId: string; sku: string | null }> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: [
      "id",
      "sku",
      "inventory.id",
      "inventory.location_levels.location_id",
    ],
    filters: { id: variantId },
  })

  const variant = variants?.[0] as
    | { sku?: string | null; inventory?: { id: string; location_levels?: { location_id: string }[] }[] }
    | undefined
  const item = variant?.inventory?.[0]
  if (!item) {
    throw new VariantNotStockManagedError(variantId)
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
    // Deliberately a plain MedusaError, NOT a VariantNotStockManagedError:
    // this is a store-wide misconfiguration (no stock location seeded at
    // all), not "this particular variant isn't stock-managed" — the bulk
    // route must NOT treat it as a silently-skippable case.
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      "No stock location exists. Seed the store before managing inventory."
    )
  }

  return { inventoryItemId: item.id, locationId, sku: variant?.sku ?? null }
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

/**
 * Merge-write the threshold onto inventory_item.metadata, preserving siblings
 * (notably `low_stock_alerted_at`, which the alert job owns).
 *
 * ⚠ Clearing MUST assign the empty string, never `delete` the key. Medusa's
 * generated update path (`@medusajs/utils` modules-sdk `AbstractService.update`)
 * runs `entity_.metadata = mergeMetadata(entity_.metadata ?? {}, update_.metadata)`
 * whenever `isPresent(update_.metadata)` — and `mergeMetadata`'s contract is
 * "a key ABSENT from the update object means keep the existing value; a key
 * set to the literal `""` means remove it" (see
 * @medusajs/utils/dist/common/merge-metadata.js). A `delete`d key on our
 * local copy is simply absent from what we send, so Medusa reads that as
 * "untouched" and silently restores the old value from the database — the
 * route would report the threshold cleared while nothing actually changed.
 * `""` is the only real "remove this key" signal.
 */
export async function setThreshold(
  scope: MedusaContainer,
  inventoryItemId: string,
  threshold: number | null
): Promise<void> {
  const inventory = scope.resolve(Modules.INVENTORY)
  const existing = await inventory.retrieveInventoryItem(inventoryItemId)
  const metadata = { ...(existing.metadata ?? {}) } as Record<string, unknown>

  if (threshold === null) {
    // "" is Medusa's own sentinel for "remove this metadata key" — see the
    // JSDoc above. A cleared threshold can never be "in alert", so the
    // stale alert stamp is cleared alongside it, the same way.
    metadata.low_stock_threshold = ""
    metadata.low_stock_alerted_at = ""
  } else {
    metadata.low_stock_threshold = threshold
  }

  await inventory.updateInventoryItems([{ id: inventoryItemId, metadata }])
}
