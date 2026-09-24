import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../modules/email"
import EmailModuleService from "../modules/email/service"
import { formatOrderNumber } from "../utils/order-number"
import { buildTrackUrl } from "../utils/order-tracking-token"
import { storefrontUrlFrom } from "../utils/frontend-url"
import { fulfillmentMethodOf } from "../utils/pickup"
import { listPickupOptionIds } from "../utils/pickup-options"
import {
  ORDER_ITEM_DETAIL_FIELDS,
  orderItemQuantity,
  orderItemUnitPrice,
} from "../utils/order-items"
import {
  isPlatformFeeLine,
  orderPlatformFeeTotal,
} from "../utils/platform-fee-config"
import { chargeBreakdownFromTotals } from "../utils/charge-breakdown"
import { getConfiguredLevies } from "../utils/levy-config"
import { loadOrderPromoCodes } from "../utils/order-promo-codes"

export default async function orderPlacedEmailHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const emailSvc = container.resolve<EmailModuleService>(EMAIL_MODULE)

  if (!emailSvc.isEnabled()) {
    logger.warn?.("[order-placed-email] email module not configured — skipping")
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
      // Goods (+ fee line) before tax and before discounts — NOT `subtotal`,
      // which Medusa defines as item_subtotal + shipping_subtotal.
      "item_subtotal",
      "shipping_subtotal",
      "tax_total",
      "discount_total",
      // Before-tax discount — discount_total INCLUDES the discount's tax.
      "discount_subtotal",
      "total",
      "items.id",
      "items.title",
      "items.product_title",
      "items.variant_title",
      "items.unit_price",
      // ⚠ Load-bearing for the totals. Medusa's decorator reads
      // `item.is_tax_inclusive ?? false` off the LOADED row; unselected, a
      // tax-inclusive line is re-taxed and `total` overstates the charge.
      "items.is_tax_inclusive",
      "items.thumbnail",
      // Carries the platform-fee flag — without it the fee is emailed as a
      // product AND left inside Subtotal, i.e. billed twice on the document.
      "items.metadata",
      ...ORDER_ITEM_DETAIL_FIELDS,
      "shipping_methods.name",
      // ⚠ Selecting ANY shipping_methods field loads the relation with only
      // those columns, and the totals decorator prices delivery off the loaded
      // `amount`. With `name` alone every confirmation email said "Delivery:
      // Free" and its Total Paid was short by the delivery (PG-2026-027).
      "shipping_methods.amount",
      "shipping_methods.is_tax_inclusive",
      // Delivery vs pickup (self-pickup, 2026-09-22) — from the charged option.
      "shipping_methods.shipping_option_id",
      "shipping_address.first_name",
      "shipping_address.last_name",
      "shipping_address.address_1",
      "shipping_address.address_2",
      "shipping_address.city",
      "shipping_address.province",
      "shipping_address.postal_code",
      "shipping_address.country_code",
      "customer.first_name",
      "customer.last_name",
    ],
  })

  const order = orders?.[0]
  if (!order || !order.email) {
    logger.warn?.(`[order-placed-email] order ${data.id} not found or has no email`)
    return
  }

  // ⚠ The platform fee is a cart line item (Medusa has no order-level fee) but
  // it is a CHARGE, not a product — it is pulled out of the item table here
  // and passed separately so the template renders it beside VAT and delivery.
  // Its amount is still inside `order.subtotal`, so that has to come out too
  // or the fee is billed twice on the same email.
  const platformFee = orderPlatformFeeTotal(order.items as any)
  const items = (order.items || [])
    .filter((i: any) => !isPlatformFeeLine(i))
    .map((i: any) => ({
      title: i.product_title || i.title || "Item",
      variant: i.variant_title || null,
      quantity: orderItemQuantity(i),
      unit_price: orderItemUnitPrice(i),
      thumbnail: i.thumbnail || null,
    }))

  const firstName =
    order.shipping_address?.first_name || order.customer?.first_name || ""
  const lastName =
    order.shipping_address?.last_name || order.customer?.last_name || ""

  const fulfillment = fulfillmentMethodOf(
    order.shipping_methods,
    await listPickupOptionIds(query),
    order.metadata?.fulfillment_method
  )
  // The shared ladder, split by the CONFIGURED levies — the same rows the
  // receipt, tracking page and admin show for this order.
  const breakdown = chargeBreakdownFromTotals(
    order as any,
    {
      platformFee,
      method: fulfillment,
      discountLabel: await loadOrderPromoCodes(query as any, order.id),
    },
    await getConfiguredLevies(query as any)
  )

  await emailSvc.sendOrderConfirmation({
    customer_email: order.email,
    customer_name: `${firstName} ${lastName}`.trim(),
    order_number: formatOrderNumber(order.display_id, order.created_at, order.id),
    order_date: order.created_at,
    delivery_method: order.shipping_methods?.[0]?.name || null,
    items,
    // Every figure here is EX-VAT except `total`, and they foot:
    //   subtotal + platform_fee − discount + delivery + VAT & Levies = total.
    // Catalogue prices are ex-VAT (user decision 2026-09-16); the item rows
    // above show ex-VAT unit prices, so the goods subtotal must be ex-VAT too
    // or the rows stop summing to it.
    subtotal:
      Math.round((Number(order.item_subtotal || 0) - platformFee) * 100) / 100,
    platform_fee: platformFee,
    shipping_total: Number(order.shipping_subtotal || 0),
    tax_total: Number(order.tax_total || 0),
    discount_total: Number((order as any).discount_subtotal || 0),
    total: Number(order.total || 0),
    breakdown,
    currency_code: order.currency_code || "ghs",
    shipping_address: order.shipping_address || null,
    track_url: buildTrackUrl(order.id, order.display_id, storefrontUrlFrom(order.metadata)),
    site_url: storefrontUrlFrom(order.metadata),
    fulfillment,
  })
}

export const config: SubscriberConfig = {
  event: "order.placed",
}
