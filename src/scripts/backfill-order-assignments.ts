import type { ExecArgs, IOrderModuleService } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { ORDER_OPS_MODULE } from "../modules/order-ops"
import type OrderOpsModuleService from "../modules/order-ops/service"

/**
 * One-off backfill: give every order an `order_assignment` row.
 *
 * `subscribers/order-ops-init.ts` has created one on `order.placed` since the
 * order-ops module shipped, so this only covers orders placed before that (or
 * the odd one where the subscriber — which deliberately swallows its own
 * errors so ops bookkeeping can never fail a checkout — didn't get there).
 *
 * WHY: an order with no row is implicitly stage "new" and unassigned, which
 * `GET /admin/pg/orders-ops` has to special-case to keep those orders visible
 * under the `new`/`unassigned` filters. Once every order has a row, that
 * special case stops firing and stage/worker filtering is a plain id whitelist.
 * The route stays correct either way — running this is an optimisation and a
 * simplification, not a fix for broken output.
 *
 * Idempotent: it only creates rows that are missing, so a second run reports
 * "nothing to backfill". It sets NO stage — the model's default is "new",
 * which is exactly what a missing row already meant, so no order changes the
 * stage it displays. (Deliberately NOT mirroring `canceled_at` into stage
 * "cancelled": that would be a behaviour change dressed up as a backfill.)
 *
 * Run (local, or local-against-prod-DB per backend/CLAUDE.md):
 *   npx medusa exec ./src/scripts/backfill-order-assignments.ts
 */
const CREATE_BATCH = 500

export default async function backfillOrderAssignments({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const orderModule = container.resolve<IOrderModuleService>(Modules.ORDER)
  const orderOps = container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)

  // `take: null` is "no LIMIT" in Medusa's buildQuery — a cap here would leave
  // orders behind and quietly report success.
  const orders = await orderModule.listOrders({}, { select: ["id"], take: null })
  const existing = await orderOps.listOrderAssignments(
    {},
    { select: ["order_id"], take: null }
  )

  const have = new Set(existing.map((a) => a.order_id))
  const missing = orders.filter((o) => !have.has(o.id))

  if (missing.length === 0) {
    logger.info(
      `[backfill-order-assignments] nothing to backfill (${orders.length} order(s), all have an assignment row)`
    )
    return
  }

  for (let i = 0; i < missing.length; i += CREATE_BATCH) {
    const batch = missing.slice(i, i + CREATE_BATCH)
    await orderOps.createOrderAssignments(
      batch.map((o) => ({ order_id: o.id }))
    )
    logger.info(
      `[backfill-order-assignments] created ${i + batch.length}/${missing.length}`
    )
  }

  logger.info(
    `[backfill-order-assignments] backfilled ${missing.length} order(s) of ${orders.length}`
  )
}
