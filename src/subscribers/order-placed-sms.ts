import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SMS_MODULE } from "../modules/sms"
import SmsModuleService from "../modules/sms/service"

/** Storefront order-number format used everywhere customer-facing. */
function orderNumber(displayId: unknown, id: string): string {
  return displayId != null ? `PG-${displayId}` : `PG-${id.slice(-8)}`
}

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

  const number = orderNumber(order.display_id, order.id)
  const frontend = process.env.FRONTEND_URL || "http://localhost:3000"
  const name =
    order.shipping_address?.first_name || order.customer?.first_name || null

  await smsSvc.sendOrderConfirmation(phone, {
    orderNumber: number,
    name,
    total: Number(order.total || 0),
    currencyCode: order.currency_code || "ghs",
    trackUrl: `${frontend}/track-order?order=${encodeURIComponent(number)}`,
  })
}

export const config: SubscriberConfig = {
  event: "order.placed",
}
