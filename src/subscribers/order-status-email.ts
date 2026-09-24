import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../modules/email"
import EmailModuleService from "../modules/email/service"
import { formatOrderNumber } from "../utils/order-number"
import {
  ORDER_STATUS_EVENTS,
  resolveOrderId,
  resolveStatusEvent,
  type StatusEventData,
} from "../utils/order-status-events"
import { fulfillmentMethodOf } from "../utils/pickup"
import { listPickupOptionIds, loadPickupPoint } from "../utils/pickup-options"
import { buildTrackUrl } from "../utils/order-tracking-token"
import { loadCustomerCourier } from "../utils/customer-courier"
import { storefrontUrlFrom } from "../utils/frontend-url"
import { isPlatformFeeLine, orderPlatformFeeTotal } from "../utils/platform-fee-config"
import { chargeBreakdownFromTotals } from "../utils/charge-breakdown"
import { getConfiguredLevies } from "../utils/levy-config"
import { loadOrderPromoCodes } from "../utils/order-promo-codes"

/**
 * Customer-facing order-status EMAIL — the email twin of order-status-sms.
 * The event → status mapping and the fulfillment → order lookup are shared
 * via utils/order-status-events.ts so the two channels can't drift.
 *
 * Honors the customer's stored channel preference: metadata.notify_email
 * (written by /store/order-lookup/notification-preferences). Absent → send.
 */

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

  const mapped = resolveStatusEvent(event.name, data)
  if (!mapped) {
    logger.warn?.(`[order-status-email] unhandled event ${event.name} — skipping`)
    return
  }

  const orderId = await resolveOrderId(query, mapped.lookup)
  if (!orderId) {
    logger.warn?.(
      `[order-status-email] no order for ${event.name} (${mapped.lookup.kind} ${mapped.lookup.id})`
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
      "email",
      "metadata",
      "total",
      // Before-tax figures for the charge breakdown (utils/charge-breakdown.ts).
      "item_subtotal",
      "shipping_subtotal",
      "discount_subtotal",
      "currency_code",
      "shipping_address.first_name",
      "customer.first_name",
      // ⚠ quantity lives on items.detail, NOT items.quantity (returns undefined)
      "items.title",
      "items.product_handle",
      // Carries the platform-fee marker — without it the fee line lists as
      // a product ("Platform Fee · 1" under the cartons, seen 2026-09-17).
      "items.metadata",
      "items.variant_title",
      "items.thumbnail",
      "items.detail.quantity",
      // The platform fee's charged amount (orderPlatformFeeTotal).
      "items.unit_price",
      "items.detail.unit_price",
      // Load-bearing for `total`: unselected, a tax-inclusive line is re-taxed.
      "items.is_tax_inclusive",
      // The "Delivery Option" row. ⚠ Selecting any shipping_methods field
      // loads the relation with only those columns and the totals decorator
      // prices delivery off the loaded `amount` — so `amount` and the
      // tax flag ride along or `total` drops the delivery.
      "shipping_methods.name",
      "shipping_methods.amount",
      "shipping_methods.is_tax_inclusive",
      // Delivery vs pickup (self-pickup, 2026-09-22) — from the charged option.
      "shipping_methods.shipping_option_id",
      // Only consumed for status "canceled" (real refund figure below), but
      // reading it here — rather than threading it through from the caller —
      // means it's correct regardless of what triggered the cancellation
      // (this route, the stage route, or Medusa's own admin UI).
      "payment_collections.status",
      "payment_collections.refunded_amount",
    ],
  })

  const order = orders?.[0]
  if (!order || !order.email) {
    logger.warn?.(
      `[order-status-email] no order/email for ${event.name} (order ${orderId})`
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

  const method = fulfillmentMethodOf(
    order.shipping_methods,
    await listPickupOptionIds(query),
    order.metadata?.fulfillment_method
  )
  const point = method === "pickup" ? await loadPickupPoint(query) : null
  // Same rule as the SMS twin: shipped + delivery + Yango reported pickup.
  const courier =
    mapped.status === "shipped" && method !== "pickup"
      ? await loadCustomerCourier(container, order.id)
      : null

  // Exclude service lines (printing setup fee) from the product summary —
  // same is_service rule as the order-lookup route — and the platform fee,
  // which is charged as a cart LINE ITEM (see utils/cart-charges.ts) and is
  // not something being delivered. Same predicate as the confirmation email.
  const goods = (order.items || []).filter(
    (i: any) => i && i.product_handle !== "print-setup" && !isPlatformFeeLine(i)
  )
  const totalUnits = goods.reduce(
    (sum: number, i: any) => sum + (Number(i.detail?.quantity) || 0),
    0
  )

  // Real refund figure for the cancellation email, so a refunded customer
  // sees the actual sum rather than generic "any applicable refunds"
  // wording. Same completed-collection-first pick as the cancel/refund route
  // and the admin order-detail route. Only set when a refund actually
  // happened — the template's refund line is otherwise omitted.
  let refundAmount: number | null = null
  if (mapped.status === "canceled") {
    const collections = order.payment_collections ?? []
    const collection =
      collections.find((c: any) => c?.status === "completed") ??
      collections[0] ??
      null
    const refunded = Number(collection?.refunded_amount ?? 0)
    refundAmount = refunded > 0 ? refunded : null
  }

  await emailSvc.sendOrderStatusUpdate({
    to: order.email,
    // The template's pre-existing (never-wired) "pickup" status is the
    // ready-for-pickup email.
    status: mapped.status === "ready_for_pickup" ? "pickup" : mapped.status,
    fulfillment: method,
    pickup: point,
    courier,
    order_number: number,
    customer_name:
      order.shipping_address?.first_name || order.customer?.first_name || null,
    track_url: buildTrackUrl(order.id, order.display_id, storefrontUrlFrom(order.metadata)),
    site_url: storefrontUrlFrom(order.metadata),
    // Delivered email's "Reorder" button: the storefront page that runs the
    // real one-click reorder for a signed-in owner (signed out → /products).
    // The id is opaque and the page enforces ownership, so it is safe in mail.
    reorder_url: `${storefrontUrlFrom(order.metadata)}/account/orders/reorder/${order.id}`,
    // "Delivery Option: Yango Delivery" on the Delivery Details card — the
    // method the customer chose at checkout, never re-derived.
    delivery_option: order.shipping_methods?.[0]?.name || null,
    products: goods
      .filter((i: any) => i.title)
      .map((i: any) => ({
        name: String(i.title),
        quantity: Number(i.detail?.quantity) || null,
        variant: i.variant_title || null,
        thumbnail: i.thumbnail || null,
      })),
    quantity_label: totalUnits > 0 ? `${totalUnits} units` : null,
    total: order.total != null ? Number(order.total) : null,
    breakdown: chargeBreakdownFromTotals(
      order as any,
      {
        platformFee: orderPlatformFeeTotal(order.items as any),
        method,
        discountLabel: await loadOrderPromoCodes(query as any, order.id),
      },
      await getConfiguredLevies(query as any)
    ),
    currency_code: order.currency_code || null,
    refund_amount: refundAmount,
  })
}

export const config: SubscriberConfig = {
  // Shared list — includes our own pg.order.ready_for_pickup (self-pickup).
  event: ORDER_STATUS_EVENTS,
}
