import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  parseThresholdOrRespond,
  resolveVariantInventory,
  setThreshold,
} from "../../resolve"

/** Set or clear one variant's low-stock threshold. */
export async function PATCH(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const threshold = parseThresholdOrRespond(
    (req.body ?? {}) as Record<string, unknown>,
    res
  )
  if (threshold === undefined) return

  const { inventoryItemId } = await resolveVariantInventory(
    req.scope,
    req.params.variantId
  )
  await setThreshold(req.scope, inventoryItemId, threshold)

  res.json({ variant_id: req.params.variantId, threshold })
}
