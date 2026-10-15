import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { STOCK_LEDGER_MODULE } from "../modules/stock-ledger"
import type { MovementKind } from "../modules/stock-ledger/models/stock-movement"
import type StockLedgerModuleService from "../modules/stock-ledger/service"

/**
 * Stock history ("ledger") - the one way our own code changes stock.
 *
 * Why it exists (2026-10-15): opening figures typed into the product page
 * REPLACED stock that sales had already reduced, and with no history the gap
 * took hours to reconstruct. Every staff stock change now goes through
 * `adjustStock`: RELATIVE (Medusa's atomic adjustInventory, never an absolute
 * set), floored at zero, optionally refused when the level moved since the
 * page showed it, and written to `stock_movement` with who/when/why.
 *
 * History is best-effort: a failed ledger write is logged, never thrown - the
 * stock change already happened and the hourly reconcile job will notice.
 */

export type Actor = { id: string | null; name: string }

export type MovementInput = {
  inventory_item_id: string
  location_id: string
  sku?: string | null
  kind: MovementKind
  change: number
  stocked_after?: number | null
  note?: string | null
  actor_id?: string | null
  actor_name?: string | null
  order_id?: string | null
  order_display_id?: number | null
  order_number?: string | null
  fulfillment_id?: string | null
}

/** The page's figure is out of date: someone (or a sale) moved the level. */
export class StaleStockError extends Error {
  override readonly name = "StaleStockError"
  constructor(
    readonly current: number,
    readonly seen: number
  ) {
    super(`Stock changed from ${seen} to ${current} since it was shown.`)
  }
}

/** The signed change that actually lands, given stock may not go below zero. */
export function clampDelta(before: number, delta: number): number {
  const n = Math.max(delta, -before)
  return n === 0 ? 0 : n // never -0
}

export async function recordMovements(
  scope: MedusaContainer,
  rows: MovementInput[]
): Promise<void> {
  if (!rows.length) return
  try {
    const ledger = scope.resolve<StockLedgerModuleService>(STOCK_LEDGER_MODULE)
    await ledger.createStockMovements(rows)
  } catch (e) {
    scope
      .resolve(ContainerRegistrationKeys.LOGGER)
      .warn?.(`[stock-ledger] history write failed: ${(e as Error).message}`)
  }
}

export type AdjustStockArgs = {
  inventoryItemId: string
  locationId: string
  /** Signed. Clamped so stock never goes below zero. */
  delta: number
  /** When set, refuse (StaleStockError) unless the level is exactly this now. */
  expectedBefore?: number
  kind: MovementKind
  note?: string | null
  actor?: Actor | null
  sku?: string | null
}

export async function adjustStock(
  scope: MedusaContainer,
  args: AdjustStockArgs
): Promise<{ before: number; after: number; applied: number }> {
  const inventory = scope.resolve(Modules.INVENTORY)
  const [level] = await inventory.listInventoryLevels({
    inventory_item_id: args.inventoryItemId,
    location_id: args.locationId,
  })
  const before = level ? Number(level.stocked_quantity ?? 0) : 0
  if (args.expectedBefore !== undefined && before !== args.expectedBefore) {
    throw new StaleStockError(before, args.expectedBefore)
  }

  const applied = clampDelta(before, args.delta)
  if (applied === 0) return { before, after: before, applied }

  let after: number
  if (!level) {
    await inventory.createInventoryLevels([
      {
        inventory_item_id: args.inventoryItemId,
        location_id: args.locationId,
        stocked_quantity: applied,
      },
    ])
    after = applied
  } else {
    const updated = await inventory.adjustInventory(
      args.inventoryItemId,
      args.locationId,
      applied
    )
    after = Number(updated.stocked_quantity)
  }

  await recordMovements(scope, [
    {
      inventory_item_id: args.inventoryItemId,
      location_id: args.locationId,
      sku: args.sku ?? null,
      kind: args.kind,
      change: applied,
      stocked_after: after,
      note: args.note ?? null,
      actor_id: args.actor?.id ?? null,
      actor_name: args.actor?.name ?? null,
    },
  ])
  return { before, after, applied }
}

/**
 * What the hourly reconcile job should write for one level, or null.
 * `movements` oldest -> newest. Expected stock = the last row whose level is
 * known exactly (`stocked_after`), plus every change recorded after it.
 */
export function reconcileLevel(
  stocked: number,
  movements: { change: number; stocked_after: number | null }[]
): { kind: "baseline" | "unexplained"; change: number; stocked_after: number } | null {
  if (!movements.length) return { kind: "baseline", change: 0, stocked_after: stocked }
  let expected = 0
  for (const m of movements) {
    expected = m.stocked_after != null ? m.stocked_after : expected + m.change
  }
  if (expected === stocked) return null
  return { kind: "unexplained", change: stocked - expected, stocked_after: stocked }
}

/** Ledger rows for one fulfilment being created (dispatch) or cancelled. */
export function fulfillmentMovements(input: {
  fulfillment: {
    id: string
    location_id?: string | null
    items?: { inventory_item_id?: string | null; quantity?: number | string | null; sku?: string | null }[] | null
  }
  order: { id: string; display_id?: number | string | null; custom_display_id?: string | null } | null
  cancelled: boolean
}): MovementInput[] {
  const { fulfillment, order, cancelled } = input
  if (!fulfillment.location_id) return []
  return (fulfillment.items ?? [])
    .filter((i) => i?.inventory_item_id && Number(i.quantity) > 0)
    .map((i) => {
      const qty = Number(i.quantity)
      return {
        inventory_item_id: i.inventory_item_id as string,
        location_id: fulfillment.location_id as string,
        sku: i.sku || null,
        kind: cancelled ? "dispatch_cancelled" : "sale_dispatched",
        change: cancelled ? qty : -qty,
        stocked_after: null,
        actor_name: "System",
        order_id: order?.id ?? null,
        order_display_id: order?.display_id != null ? Number(order.display_id) : null,
        order_number: order?.custom_display_id ?? null,
        fulfillment_id: fulfillment.id,
      }
    })
}
