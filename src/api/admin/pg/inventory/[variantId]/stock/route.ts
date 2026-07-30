import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { resolveVariantInventory } from "../../resolve"
import { applyDelta, parseDelta } from "../../stock-delta"

/**
 * Adjust a variant's stock by a signed delta.
 *
 * ⚠ NOT ATOMIC. Medusa's inventory module exposes no increment operation —
 * only an absolute stocked_quantity — so this reads then writes. Two staff
 * adjusting the same variant in the same instant can lose one write. Accepted
 * for a small team; the re-read immediately before the write keeps the window
 * as small as it can be without a lock.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const delta = parseDelta((req.body ?? {}) as Record<string, unknown>)
  if (delta === undefined) {
    res.status(400).json({
      message: "delta must be a non-zero whole number.",
    })
    return
  }

  const { inventoryItemId, locationId } = await resolveVariantInventory(
    req.scope,
    req.params.variantId
  )
  const inventory = req.scope.resolve(Modules.INVENTORY)

  const levels = await inventory.listInventoryLevels({
    inventory_item_id: inventoryItemId,
    location_id: locationId,
  })
  const level = levels?.[0]

  let stockedQuantity: number
  if (!level) {
    // No level at this location yet — create one. A negative first adjustment
    // clamps to 0 via applyDelta.
    stockedQuantity = applyDelta(0, delta)
    await inventory.createInventoryLevels([
      {
        inventory_item_id: inventoryItemId,
        location_id: locationId,
        stocked_quantity: stockedQuantity,
      },
    ])
  } else {
    stockedQuantity = applyDelta(Number(level.stocked_quantity ?? 0), delta)
    // inventory_item_id and location_id are REQUIRED on UpdateInventoryLevelInput
    // (not just id) per the installed @medusajs/types — omitting them fails
    // to compile.
    await inventory.updateInventoryLevels([
      {
        id: level.id,
        inventory_item_id: inventoryItemId,
        location_id: locationId,
        stocked_quantity: stockedQuantity,
      },
    ])
  }

  res.json({ variant_id: req.params.variantId, stocked_quantity: stockedQuantity })
}
