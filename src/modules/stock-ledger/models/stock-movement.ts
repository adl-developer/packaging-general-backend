import { model } from "@medusajs/framework/utils"

/**
 * What moved a stock level. Shown on the Inventory screen's History dialog.
 *
 * - opening:              stock a product/variant was CREATED with (product form)
 * - baseline:             "history starts here" row written by the reconcile job
 *                         for a level that had no movements yet
 * - adjustment:           staff Add Stock / product-page adjust (+ or -)
 * - sale_dispatched:      an order's fulfilment was created (stock deducted)
 * - dispatch_cancelled:   that fulfilment was cancelled (stock returned)
 * - staff_hold_fulfilled: a staff reservation was fulfilled (stock deducted)
 * - unexplained:          the level moved and nothing above recorded it (Medusa's
 *                         own admin, a script, SQL) - found by the reconcile job
 */
export const MOVEMENT_KINDS = [
  "opening",
  "baseline",
  "adjustment",
  "sale_dispatched",
  "dispatch_cancelled",
  "staff_hold_fulfilled",
  "unexplained",
] as const

export type MovementKind = (typeof MOVEMENT_KINDS)[number]

/**
 * One change to one inventory level (item x location). `change` is signed.
 * `stocked_after` is the level right after the change WHEN KNOWN EXACTLY (our
 * own writes read it back from Medusa); event-driven rows leave it null and the
 * reconcile job works from the last known value plus the changes since.
 */
const StockMovement = model
  .define("stock_movement", {
    id: model.id({ prefix: "stkmv" }).primaryKey(),
    inventory_item_id: model.text(),
    location_id: model.text(),
    sku: model.text().nullable(),
    kind: model.enum([...MOVEMENT_KINDS]),
    change: model.number(),
    stocked_after: model.number().nullable(),
    note: model.text().nullable(),
    actor_id: model.text().nullable(),
    actor_name: model.text().nullable(),
    order_id: model.text().nullable(),
    order_display_id: model.number().nullable(),
    order_number: model.text().nullable(),
    fulfillment_id: model.text().nullable(),
  })
  .indexes([
    { on: ["inventory_item_id", "location_id"] },
    { on: ["fulfillment_id"] },
  ])

export default StockMovement
