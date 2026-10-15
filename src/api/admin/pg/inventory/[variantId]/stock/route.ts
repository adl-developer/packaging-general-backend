import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { StaleStockError, adjustStock } from "../../../../../../utils/stock-ledger"
import { resolveActor } from "../../../helpers"
import { resolveVariantInventory } from "../../resolve"
import { parseDelta, parseExpectedStock, parseStockNote } from "../../stock-delta"

/**
 * Adjust a variant's stock by a signed delta (Inventory -> Add Stock).
 *
 * Relative and atomic (Medusa's adjustInventory), floored at zero, and written
 * to the stock history with who did it and the optional reason. When the page
 * sends `expected_stock` (the figure it showed), a level that has moved since
 * is refused with 409 instead of applied on top of a number nobody saw.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const body = (req.body ?? {}) as Record<string, unknown>
  const delta = parseDelta(body)
  if (delta === undefined) {
    res.status(400).json({ message: "delta must be a non-zero whole number." })
    return
  }
  const expected = parseExpectedStock(body)
  if (expected === null) {
    res.status(400).json({ message: "expected_stock must be a whole number of 0 or more." })
    return
  }

  const { inventoryItemId, locationId, sku } = await resolveVariantInventory(
    req.scope,
    req.params.variantId
  )
  try {
    const { after } = await adjustStock(req.scope, {
      inventoryItemId,
      locationId,
      delta,
      expectedBefore: expected,
      kind: "adjustment",
      note: parseStockNote(body),
      actor: await resolveActor(req),
      sku,
    })
    res.json({ variant_id: req.params.variantId, stocked_quantity: after })
  } catch (e) {
    if (e instanceof StaleStockError) {
      res.status(409).json({
        code: "stock_changed",
        message: `Stock is now ${new Intl.NumberFormat("en-GH").format(e.current)}, not ${new Intl.NumberFormat("en-GH").format(e.seen)} as shown (an order may have been dispatched). Nothing was changed. Close this and try again.`,
        stocked_quantity: e.current,
      })
      return
    }
    throw e
  }
}
