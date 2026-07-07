import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ORDER_OPS_MODULE } from "../modules/order-ops"
import OrderOpsModuleService from "../modules/order-ops/service"

/**
 * Seed the order-ops row (stage "new") and the "created" activity event when
 * an order is placed, so the admin claim/timeline widgets have data without a
 * lazy upsert on first view. Never throws — ops bookkeeping must not disturb
 * order placement.
 */
export default async function orderOpsInitHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const orderOps = container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)

  try {
    await orderOps.ensureAssignment(data.id)

    const { data: orders } = await query.graph({
      entity: "order",
      filters: { id: data.id },
      fields: [
        "id",
        "email",
        "customer.first_name",
        "customer.last_name",
        "shipping_address.first_name",
        "shipping_address.last_name",
      ],
    })
    const order = orders?.[0]

    const actorName =
      [
        order?.shipping_address?.first_name || order?.customer?.first_name,
        order?.shipping_address?.last_name || order?.customer?.last_name,
      ]
        .filter(Boolean)
        .join(" ") ||
      order?.email ||
      "Customer"

    await orderOps.createOrderActivities({
      order_id: data.id,
      type: "created",
      actor_name: actorName,
    })
  } catch (e) {
    logger.warn?.(
      `[order-ops-init] failed for order ${data.id}: ${(e as Error).message}`
    )
  }
}

export const config: SubscriberConfig = {
  event: "order.placed",
}
