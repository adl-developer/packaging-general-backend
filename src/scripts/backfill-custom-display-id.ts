import type { ExecArgs, IOrderModuleService } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { formatOrderNumber } from "../utils/order-number"

/**
 * One-off backfill: stamp custom_display_id ("PG-YYYY-XXX") on orders placed
 * before the order-placed-custom-display-id subscriber existed. Idempotent —
 * only touches orders where custom_display_id is unset.
 *
 * Run (local, or local-against-prod-DB per backend/CLAUDE.md):
 *   npx medusa exec ./src/scripts/backfill-custom-display-id.ts
 */
export default async function backfillCustomDisplayId({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const orderModule = container.resolve<IOrderModuleService>(Modules.ORDER)

  const { data: orders } = await query.graph({
    entity: "order",
    fields: ["id", "display_id", "created_at", "custom_display_id"],
    pagination: { take: 1000 },
  })

  const missing = (orders ?? []).filter(
    (o) => o.display_id != null && !o.custom_display_id
  )

  if (missing.length === 0) {
    logger.info("[backfill-custom-display-id] nothing to backfill")
    return
  }

  await orderModule.updateOrders(
    missing.map(
      (o) =>
        ({
          id: o.id,
          custom_display_id: formatOrderNumber(o.display_id, o.created_at, o.id),
        }) as any
    )
  )

  for (const o of missing) {
    logger.info(
      `[backfill-custom-display-id] ${o.id} → ${formatOrderNumber(o.display_id, o.created_at, o.id)}`
    )
  }
  logger.info(`[backfill-custom-display-id] backfilled ${missing.length} order(s)`)
}
