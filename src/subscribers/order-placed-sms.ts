import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SMS_MODULE } from "../modules/sms"
import SmsModuleService from "../modules/sms/service"
import { formatOrderNumber } from "../utils/order-number"
import { buildTrackUrl } from "../utils/order-tracking-token"
import { storefrontUrlFrom } from "../utils/frontend-url"

export default async function orderPlacedSmsHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const smsSvc = container.resolve<SmsModuleService>(SMS_MODULE)

  if (!smsSvc.isEnabled()) {
    logger.warn?.("[order-placed-sms] SMS module not configured — skipping")
    return
  }

  const { data: orders } = await query.graph({
    entity: "order",
    filters: { id: data.id },
    fields: [
      "id",
      "display_id",
      "created_at",
      "total",
      "currency_code",
      "metadata",
      "shipping_address.phone",
      "shipping_address.first_name",
      "customer.phone",
      "customer.first_name",
    ],
  })

  const order = orders?.[0]
  if (!order) {
    logger.warn?.(`[order-placed-sms] order ${data.id} not found`)
    return
  }

  // Phone priority: delivery form → cart/order metadata → customer profile.
  const phone =
    order.shipping_address?.phone ||
    (order.metadata?.contact_phone as string | undefined) ||
    order.customer?.phone

  if (!phone) {
    logger.info?.(`[order-placed-sms] order ${data.id} has no phone — skipping SMS`)
    return
  }

  const number = formatOrderNumber(order.display_id, order.created_at, order.id)
  const name =
    order.shipping_address?.first_name || order.customer?.first_name || null

  await smsSvc.sendOrderConfirmation(phone, {
    orderId: order.id,
    orderNumber: number,
    name,
    total: Number(order.total || 0),
    currencyCode: order.currency_code || "ghs",
    // Opaque token link — no order number/email in the URL.
    // Short form (`/t/24.…`) — an SMS is billed per 160-char segment.
    trackUrl: buildTrackUrl(order.id, order.display_id, storefrontUrlFrom(order.metadata)),
  })
}

export const config: SubscriberConfig = {
  event: "order.placed",
}
