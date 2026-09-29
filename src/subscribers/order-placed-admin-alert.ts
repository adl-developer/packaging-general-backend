import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../modules/email"
import EmailModuleService from "../modules/email/service"
import { formatOrderNumber } from "../utils/order-number"
import { fulfillmentMethodOf } from "../utils/pickup"
import { listPickupOptionIds } from "../utils/pickup-options"
import {
  ORDER_ITEM_DETAIL_FIELDS,
  orderItemQuantity,
  orderItemUnitPrice,
} from "../utils/order-items"
import { isPlatformFeeLine } from "../utils/platform-fee-config"
import { activeAdminEmails } from "../utils/admin-recipients"

/**
 * Tells the admin team a new order came in (user request 2026-09-29).
 *
 * Recipients are every active portal user, whatever their role — the same
 * audience as the stock-alert job (see utils/admin-recipients.ts).
 *
 * Independent of the customer's confirmation email (order-placed-email.ts):
 * a separate subscriber, so a failure in either never costs the other its
 * send. Like every email here it never throws — a missed alert is logged, and
 * the order itself is unaffected.
 */
export default async function orderPlacedAdminAlertHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const emailSvc = container.resolve<EmailModuleService>(EMAIL_MODULE)

  if (!emailSvc.isEnabled()) {
    logger.warn?.("[order-admin-alert] email module not configured, skipping")
    return
  }

  try {
    const recipients = await activeAdminEmails(query as any)
    if (!recipients.length) {
      logger.warn?.(`[order-admin-alert] no admin users to notify for order ${data.id}`)
      return
    }

    const { data: orders } = await query.graph({
      entity: "order",
      filters: { id: data.id },
      fields: [
        "id",
        "metadata",
        "display_id",
        "created_at",
        "email",
        "currency_code",
        "total",
        // ⚠ Load-bearing for `total` — Medusa's totals decorator only sees
        // what is SELECTED. See order-placed-email.ts for the incidents
        // (PG-2026-027: delivery priced at 0 without `shipping_methods.amount`).
        "items.is_tax_inclusive",
        "items.unit_price",
        "items.title",
        "items.product_title",
        "items.variant_title",
        "items.thumbnail",
        // Carries the platform-fee flag, so the fee line isn't listed as a product.
        "items.metadata",
        ...ORDER_ITEM_DETAIL_FIELDS,
        "shipping_methods.name",
        "shipping_methods.amount",
        "shipping_methods.is_tax_inclusive",
        "shipping_methods.shipping_option_id",
        "shipping_address.first_name",
        "shipping_address.last_name",
        "shipping_address.phone",
        "shipping_address.address_1",
        "shipping_address.address_2",
        "shipping_address.city",
        "shipping_address.province",
        "customer.first_name",
        "customer.last_name",
        "customer.phone",
      ],
    })

    const order = orders?.[0]
    if (!order) {
      logger.warn?.(`[order-admin-alert] order ${data.id} not found`)
      return
    }

    const items = (order.items || [])
      .filter((i: any) => !isPlatformFeeLine(i))
      .map((i: any) => ({
        title: i.product_title || i.title || "Item",
        variant: i.variant_title || null,
        quantity: orderItemQuantity(i),
        unit_price: orderItemUnitPrice(i),
        thumbnail: i.thumbnail || null,
      }))

    const addr = order.shipping_address
    const name = [
      addr?.first_name || order.customer?.first_name,
      addr?.last_name || order.customer?.last_name,
    ]
      .filter(Boolean)
      .join(" ")

    const fulfillment = fulfillmentMethodOf(
      order.shipping_methods,
      await listPickupOptionIds(query),
      order.metadata?.fulfillment_method
    )

    const orderNumber = formatOrderNumber(order.display_id, order.created_at, order.id)
    const result = await emailSvc.sendNewOrderAlert({
      to: recipients,
      order_number: orderNumber,
      order_date: order.created_at,
      customer_name: name || null,
      customer_email: order.email || null,
      customer_phone: addr?.phone || order.customer?.phone || null,
      items,
      total: Number(order.total || 0),
      currency_code: order.currency_code || "ghs",
      fulfillment,
      delivery_method: order.shipping_methods?.[0]?.name || null,
      shipping_address: addr || null,
    })

    if (!result.sent) {
      logger.error?.(
        `[order-admin-alert] ${orderNumber} not delivered: ${result.error ?? "unknown error"}`
      )
    }
  } catch (err: any) {
    logger.error?.(
      `[order-admin-alert] failed for order ${data.id}: ${err?.message || String(err)}`
    )
  }
}

export const config: SubscriberConfig = {
  event: "order.placed",
}
