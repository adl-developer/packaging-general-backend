import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../modules/email"
import EmailModuleService from "../modules/email/service"
import type { OrderStatusEmailStatus } from "../modules/email/templates/order-status"
import { formatOrderNumber } from "../utils/order-number"

/**
 * Customer-facing order-status EMAIL — the email twin of order-status-sms.
 * Same event → status mapping; keep the two in sync:
 *   order.fulfillment_created  → "processing"  (data: { order_id, fulfillment_id })
 *   shipment.created           → "shipped"     (data: { id: fulfillmentId, no_notification })
 *   delivery.created           → "delivered"   (data: { id: fulfillmentId, no_notification })
 *   order.canceled             → "canceled"    (data: { id: orderId })
 *
 * Honors the customer's stored channel preference: metadata.notify_email
 * (written by /store/order-lookup/notification-preferences). Absent → send.
 */

type StatusEventData = {
  id?: string
  order_id?: string
  no_notification?: boolean
}

function resolve(
  eventName: string,
  data: StatusEventData
): { status: OrderStatusEmailStatus; filters: Record<string, unknown> } | null {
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

export default async function orderStatusEmailHandler({
  event,
  container,
}: SubscriberArgs<StatusEventData>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const emailSvc = container.resolve<EmailModuleService>(EMAIL_MODULE)

  if (!emailSvc.isEnabled()) {
    logger.warn?.("[order-status-email] email module not configured — skipping")
    return
  }

  const data = event.data || {}

  // Admin can suppress the customer notification on ship/deliver actions.
  if (data.no_notification === true) {
    logger.info?.(
      `[order-status-email] ${event.name} flagged no_notification — skipping`
    )
    return
  }

  const mapped = resolve(event.name, data)
  if (!mapped) {
    logger.warn?.(`[order-status-email] unhandled event ${event.name} — skipping`)
    return
  }

  const { data: orders } = await query.graph({
    entity: "order",
    filters: mapped.filters,
    fields: [
      "id",
      "display_id",
      "created_at",
      "email",
      "metadata",
      "shipping_address.first_name",
      "customer.first_name",
    ],
  })

  const order = orders?.[0]
  if (!order || !order.email) {
    logger.warn?.(
      `[order-status-email] no order/email for ${event.name} (${JSON.stringify(mapped.filters)})`
    )
    return
  }

  if (order.metadata?.notify_email === false) {
    logger.info?.(
      `[order-status-email] order ${order.id} opted out of email updates — skipping`
    )
    return
  }

  const number = formatOrderNumber(order.display_id, order.created_at, order.id)
  const frontend = process.env.FRONTEND_URL || "http://localhost:3000"

  await emailSvc.sendOrderStatusUpdate({
    to: order.email,
    status: mapped.status,
    order_number: number,
    customer_name:
      order.shipping_address?.first_name || order.customer?.first_name || null,
    track_url: `${frontend}/track-order?order=${encodeURIComponent(number)}&email=${encodeURIComponent(order.email)}`,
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
