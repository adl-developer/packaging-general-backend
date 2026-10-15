import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { STOCK_LEDGER_MODULE } from "../modules/stock-ledger"
import type StockLedgerModuleService from "../modules/stock-ledger/service"
import { fulfillmentMovements, recordMovements } from "../utils/stock-ledger"

const CREATED = "order.fulfillment_created"
const CANCELED = "order.fulfillment_canceled"

/**
 * Stock history for the stock Medusa moves itself: creating an order's
 * fulfilment (our stage moves, the Yango poller, Medusa's own admin) deducts
 * stock, and cancelling it returns stock. One ledger row per stocked item,
 * with the order number, "System" as the actor.
 *
 * Idempotent per fulfilment + kind + item, so a redelivered event never
 * double-counts. Never throws: history must not break the order flow, and
 * the hourly reconcile job catches anything missed here.
 */
export default async function stockLedgerFulfillment({
  event: { name, data },
  container,
}: SubscriberArgs<{ order_id: string; fulfillment_id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const cancelled = name === CANCELED
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const [{ data: fulfillments }, { data: orders }] = await Promise.all([
      query.graph({
        entity: "fulfillment",
        fields: ["id", "location_id", "items.inventory_item_id", "items.quantity", "items.sku"],
        filters: { id: data.fulfillment_id },
      }),
      query.graph({
        entity: "order",
        fields: ["id", "display_id", "custom_display_id"],
        filters: { id: data.order_id },
      }),
    ])
    const fulfillment = fulfillments?.[0]
    if (!fulfillment) return

    const rows = fulfillmentMovements({
      fulfillment: fulfillment as Parameters<typeof fulfillmentMovements>[0]["fulfillment"],
      order: (orders?.[0] as unknown as Parameters<typeof fulfillmentMovements>[0]["order"]) ?? null,
      cancelled,
    })
    if (!rows.length) return

    const ledger = container.resolve<StockLedgerModuleService>(STOCK_LEDGER_MODULE)
    const kind = cancelled ? "dispatch_cancelled" : "sale_dispatched"
    const already = await ledger.listStockMovements({
      fulfillment_id: data.fulfillment_id,
      kind,
    })
    const seen = new Set(already.map((m) => m.inventory_item_id))
    await recordMovements(
      container,
      rows.filter((r) => !seen.has(r.inventory_item_id))
    )
  } catch (e) {
    logger.warn?.(
      `[stock-ledger] ${name} for ${data.fulfillment_id} not recorded: ${(e as Error).message}`
    )
  }
}

export const config: SubscriberConfig = {
  event: [CREATED, CANCELED],
}
