import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import type { IOrderModuleService } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { formatOrderNumber } from "../utils/order-number"

/**
 * Stamps order.custom_display_id with the customer-facing "PG-YYYY-XXX"
 * number right after placement, so the admin Orders table (with the
 * view_configurations feature flag) shows the same number customers see
 * in SMS/email/order-lookup.
 *
 * Why a subscriber and NOT the order module's `generateCustomDisplayId`
 * option: that hook runs BEFORE the row is inserted, so the serial
 * `display_id` our format derives from doesn't exist yet at that point.
 * Post-placement stamping keeps a single source of truth (display_id).
 */
export default async function orderPlacedCustomDisplayIdHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const { data: orders } = await query.graph({
    entity: "order",
    filters: { id: data.id },
    fields: ["id", "display_id", "created_at"],
  })

  const order = orders?.[0]
  if (!order?.display_id) {
    logger.warn?.(
      `[custom-display-id] order ${data.id} not found or has no display_id — skipping`
    )
    return
  }

  const customDisplayId = formatOrderNumber(
    order.display_id,
    order.created_at,
    order.id
  )

  const orderModule = container.resolve<IOrderModuleService>(Modules.ORDER)
  // custom_display_id is a real Order column but isn't in UpdateOrderDTO's
  // typings; updateOrders forwards fields to the model update untouched.
  await orderModule.updateOrders([
    { id: order.id, custom_display_id: customDisplayId } as any,
  ])

  logger.info?.(
    `[custom-display-id] order ${data.id} → ${customDisplayId}`
  )
}

export const config: SubscriberConfig = {
  event: "order.placed",
}
