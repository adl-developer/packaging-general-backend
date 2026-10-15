import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { STOCK_LEDGER_MODULE } from "../../../../../../modules/stock-ledger"
import type StockLedgerModuleService from "../../../../../../modules/stock-ledger/service"
import { parseHistoryLimit, toHistoryRow } from "../../history"
import { resolveVariantInventory } from "../../resolve"

/**
 * A variant's stock history, newest first, plus its current stocked quantity
 * (Inventory screen -> History). Read-only; any portal user may view it.
 */
export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const limit = parseHistoryLimit((req.query as Record<string, unknown>)?.limit)
  const { inventoryItemId, locationId, sku } = await resolveVariantInventory(
    req.scope,
    req.params.variantId
  )
  const ledger = req.scope.resolve<StockLedgerModuleService>(STOCK_LEDGER_MODULE)
  const inventory = req.scope.resolve(Modules.INVENTORY)

  const [movements, levels] = await Promise.all([
    ledger.listStockMovements(
      { inventory_item_id: inventoryItemId, location_id: locationId },
      { order: { created_at: "DESC" }, take: limit }
    ),
    inventory.listInventoryLevels({
      inventory_item_id: inventoryItemId,
      location_id: locationId,
    }),
  ])

  res.json({
    variant_id: req.params.variantId,
    sku,
    stocked_quantity: Number(levels?.[0]?.stocked_quantity ?? 0),
    movements: movements.map((m) =>
      toHistoryRow(m as unknown as Parameters<typeof toHistoryRow>[0])
    ),
  })
}
