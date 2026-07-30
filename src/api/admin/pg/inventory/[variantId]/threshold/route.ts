import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  parseThreshold,
  resolveVariantInventory,
  setThreshold,
} from "../../resolve"

/** Set or clear one variant's low-stock threshold. */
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

  const { inventoryItemId } = await resolveVariantInventory(
    req.scope,
    req.params.variantId
  )
  await setThreshold(req.scope, inventoryItemId, threshold)

  res.json({ variant_id: req.params.variantId, threshold })
}
