import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { STOCK_LEDGER_MODULE } from "../modules/stock-ledger"
import type StockLedgerModuleService from "../modules/stock-ledger/service"
import {
  type MovementInput,
  reconcileLevel,
  recordMovements,
} from "../utils/stock-ledger"

/** Levels touched this recently are left for the next run: a dispatch's
 *  history row is written by an event subscriber a moment AFTER the stock
 *  moved, and reconciling in between would count it twice. */
const SETTLE_MS = 10 * 60 * 1000

/**
 * Hourly: make every stock level's history add up.
 *
 * - A level with no history gets a "baseline" row (history starts here) - this
 *   is how existing stock enters the ledger after the deploy, no backfill.
 * - A level whose history (last exact figure + changes since) disagrees with
 *   the real number gets an "unexplained" row for the difference: stock moved
 *   somewhere nothing recorded (Medusa's own admin, a script, SQL). Visible in
 *   the History dialog, so a mystery change is spotted within the hour.
 *
 * Pure rule: `reconcileLevel` in utils/stock-ledger.ts (src/jobs is a Medusa
 * resource dir - helpers must not live here).
 */
export default async function stockLedgerReconcile(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const inventory = container.resolve(Modules.INVENTORY)
    const ledger = container.resolve<StockLedgerModuleService>(STOCK_LEDGER_MODULE)

    const levels = await inventory.listInventoryLevels({}, { take: 5000 })
    const ids = [...new Set(levels.map((l) => l.inventory_item_id))]
    const items = ids.length
      ? await inventory.listInventoryItems({ id: ids }, { select: ["id", "sku"], take: 5000 })
      : []
    const skuOf = new Map(items.map((i) => [i.id, i.sku ?? null]))
    const settled = Date.now() - SETTLE_MS

    const rows: MovementInput[] = []
    for (const level of levels) {
      if (new Date(level.updated_at as unknown as string).getTime() > settled) continue
      const history = await ledger.listStockMovements(
        { inventory_item_id: level.inventory_item_id, location_id: level.location_id },
        { select: ["change", "stocked_after", "created_at"], order: { created_at: "ASC" }, take: 100000 }
      )
      const plan = reconcileLevel(
        Number(level.stocked_quantity ?? 0),
        history.map((m) => ({
          change: Number(m.change),
          stocked_after: m.stocked_after == null ? null : Number(m.stocked_after),
        }))
      )
      if (!plan) continue
      rows.push({
        inventory_item_id: level.inventory_item_id,
        location_id: level.location_id,
        sku: skuOf.get(level.inventory_item_id) ?? null,
        ...plan,
        note:
          plan.kind === "baseline"
            ? "Stock history starts here"
            : "Changed outside the admin portal (not recorded at the time)",
        actor_name: "System",
      })
    }
    await recordMovements(container, rows)
    if (rows.length) {
      logger.info?.(`[stock-ledger] reconcile wrote ${rows.length} row(s)`)
    }
  } catch (e) {
    logger.warn?.(`[stock-ledger] reconcile failed: ${(e as Error).message}`)
  }
}

export const config = {
  name: "stock-ledger-reconcile",
  schedule: "20 * * * *",
}
