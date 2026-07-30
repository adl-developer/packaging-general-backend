import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  VariantNotStockManagedError,
  parseThresholdOrRespond,
  resolveProductVariantIds,
  resolveVariantInventory,
  setThreshold,
} from "../../../resolve"

/** Apply one threshold to every stock-managed variant of a product — the
 *  product row's pencil, so staff don't have to set each size by hand. */
export async function PATCH(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const threshold = parseThresholdOrRespond(
    (req.body ?? {}) as Record<string, unknown>,
    res
  )
  if (threshold === undefined) return

  const variantIds = await resolveProductVariantIds(
    req.scope,
    req.params.productId
  )

  let applied = 0
  for (const variantId of variantIds) {
    try {
      const { inventoryItemId } = await resolveVariantInventory(req.scope, variantId)
      await setThreshold(req.scope, inventoryItemId, threshold)
      applied += 1
    } catch (err) {
      // A variant with no inventory item isn't stock-managed — it simply has
      // no threshold to set, so skip it, not a failure. Anything else (e.g.
      // the store has no stock location at all) is a real misconfiguration
      // and must propagate rather than silently reporting variants_updated: 0.
      if (err instanceof VariantNotStockManagedError) continue
      throw err
    }
  }

  res.json({ product_id: req.params.productId, threshold, variants_updated: applied })
}
