import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SMS_MODULE } from "../modules/sms"
import SmsModuleService from "../modules/sms/service"
import { formatOrderNumber } from "../utils/order-number"
import {
  resolveOrderId,
  resolveStatusEvent,
  type StatusEventData,
} from "../utils/order-status-events"
import { buildTrackUrl } from "../utils/order-tracking-token"

/**
 * Customer-facing order-status SMS. One handler bound to the status-change
 * events Medusa emits when an admin progresses an order — the event → status
 * mapping (and the fulfillment → order lookup) lives in
 * utils/order-status-events.ts, shared with the email twin.
 *
 * Order confirmation itself is handled separately by order-placed-sms.
 */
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

  const mapped = resolveStatusEvent(event.name, data)
  if (!mapped) {
    logger.warn?.(`[order-status-sms] unhandled event ${event.name} — skipping`)
    return
  }

  const orderId = await resolveOrderId(query, mapped.lookup)
  if (!orderId) {
    logger.warn?.(
      `[order-status-sms] no order for ${event.name} (${mapped.lookup.kind} ${mapped.lookup.id})`
    )
    return
  }

  const { data: orders } = await query.graph({
    entity: "order",
    filters: { id: orderId },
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
    logger.warn?.(`[order-status-sms] order ${orderId} not found for ${event.name}`)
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
    // Short form (`/t/24.…`) — an SMS is billed per 160-char segment.
    trackUrl: buildTrackUrl(order.id, order.display_id),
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
