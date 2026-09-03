import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SMS_MODULE } from "../modules/sms"
import SmsModuleService from "../modules/sms/service"
import type { OrderSmsStatus } from "../modules/sms/templates/order-sms"
import { formatOrderNumber } from "../utils/order-number"
import { buildTrackUrl } from "../utils/order-tracking-token"

/**
 * Customer-facing order-status SMS. One handler bound to the status-change
 * events Medusa emits when an admin progresses an order:
 *   order.fulfillment_created  → "processing"  (data: { order_id, fulfillment_id })
 *   shipment.created           → "shipped"     (data: { id: fulfillmentId, no_notification })
 *   delivery.created           → "delivered"   (data: { id: fulfillmentId, no_notification })
 *   order.canceled             → "canceled"    (data: { id: orderId })
 *
 * Order confirmation itself is handled separately by order-placed-sms.
 */

type StatusEventData = {
  id?: string
  order_id?: string
  no_notification?: boolean
}

/** Map the firing event → status + how to locate the owning order. */
function resolve(
  eventName: string,
  data: StatusEventData
): { status: OrderSmsStatus; filters: Record<string, unknown> } | null {
  switch (eventName) {
    case "order.fulfillment_created":
      return data.order_id
        ? { status: "processing", filters: { id: data.order_id } }
        : null
    case "shipment.created":
      return data.id
        ? { status: "shipped", filters: { fulfillments: { id: data.id } } }
        : null
    case "delivery.created":
      return data.id
        ? { status: "delivered", filters: { fulfillments: { id: data.id } } }
        : null
    case "order.canceled":
      return data.id ? { status: "canceled", filters: { id: data.id } } : null
    default:
      return null
  }
}

export default async function orderStatusSmsHandler({
  event,
  container,
}: SubscriberArgs<StatusEventData>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const smsSvc = container.resolve<SmsModuleService>(SMS_MODULE)

  if (!smsSvc.isEnabled()) {
    logger.warn?.("[order-status-sms] SMS module not configured — skipping")
    return
  }

  const data = event.data || {}

  // Admin can suppress the customer notification on ship/deliver actions.
  if (data.no_notification === true) {
    logger.info?.(`[order-status-sms] ${event.name} flagged no_notification — skipping`)
    return
  }

  const mapped = resolve(event.name, data)
  if (!mapped) {
    logger.warn?.(`[order-status-sms] unhandled event ${event.name} — skipping`)
    return
  }

  const { data: orders } = await query.graph({
    entity: "order",
    filters: mapped.filters,
    fields: [
      "id",
      "display_id",
      "created_at",
      "metadata",
      "shipping_address.phone",
      "shipping_address.first_name",
      "customer.phone",
      "customer.first_name",
    ],
  })

  const order = orders?.[0]
  if (!order) {
    logger.warn?.(
      `[order-status-sms] no order for ${event.name} (${JSON.stringify(mapped.filters)})`
    )
    return
  }

  // Channel preference written by /store/order-lookup/notification-preferences.
  // Absent → send (default opt-in, matching the confirmation-page toggle).
  if (order.metadata?.notify_sms === false) {
    logger.info?.(
      `[order-status-sms] order ${order.id} opted out of SMS updates — skipping`
    )
    return
  }

  const phone =
    order.shipping_address?.phone ||
    (order.metadata?.contact_phone as string | undefined) ||
    order.customer?.phone

  if (!phone) {
    logger.info?.(`[order-status-sms] order ${order.id} has no phone — skipping SMS`)
    return
  }

  const number = formatOrderNumber(order.display_id, order.created_at, order.id)

  await smsSvc.sendOrderStatusUpdate(phone, mapped.status, {
    orderId: order.id,
    orderNumber: number,
    name: order.shipping_address?.first_name || order.customer?.first_name || null,
    // Opaque token link — no order number/email in the URL.
    trackUrl: buildTrackUrl(order.id),
  })
}

export const config: SubscriberConfig = {
  event: [
    "order.fulfillment_created",
    "shipment.created",
    "delivery.created",
    "order.canceled",
  ],
}
