import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ORDER_OPS_MODULE } from "../modules/order-ops"
import OrderOpsModuleService from "../modules/order-ops/service"

/**
 * Mirror a native order cancellation (done through Medusa's own admin UI or
 * API) into the advisory order-ops stage so the dashboard chips and claim
 * widget don't show a cancelled order as still in flight.
 */
export default async function orderOpsCanceledHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const orderOps = container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)

  try {
    const assignment = await orderOps.ensureAssignment(data.id)
    if (assignment.stage === "cancelled") {
      return
    }
    await orderOps.updateOrderAssignments({
      id: assignment.id,
      stage: "cancelled",
    })
    await orderOps.createOrderActivities({
      order_id: data.id,
      type: "stage_changed",
      actor_name: "System",
      detail: `${assignment.stage} → cancelled (order canceled in Medusa)`,
    })
  } catch (e) {
    logger.warn?.(
      `[order-ops-canceled] failed for order ${data.id}: ${(e as Error).message}`
    )
  }
}

export const config: SubscriberConfig = {
  event: "order.canceled",
}
