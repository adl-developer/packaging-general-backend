import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  parseThreshold,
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
  const threshold = parseThreshold(
    (req.body ?? {}) as Record<string, unknown>
  )
  if (threshold === undefined) {
    res.status(400).json({
      message: "threshold must be a whole number of 0 or more, or null to clear it.",
    })
    return
  }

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
    } catch {
      // Variants without an inventory item aren't stock-managed and simply
      // have no threshold to set — skipping them is correct, not an error.
    }
  }

  res.json({ product_id: req.params.productId, threshold, variants_updated: applied })
}
