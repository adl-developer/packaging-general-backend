import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../modules/email"
import EmailModuleService from "../modules/email/service"
import type { OrderStatusEmailStatus } from "../modules/email/templates/order-status"
import { formatOrderNumber } from "../utils/order-number"
import { buildTrackUrl } from "../utils/order-tracking-token"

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
      "total",
      "currency_code",
      "shipping_address.first_name",
      "customer.first_name",
      // ⚠ quantity lives on items.detail, NOT items.quantity (returns undefined)
      "items.title",
      "items.product_handle",
      "items.variant_title",
      "items.thumbnail",
      "items.detail.quantity",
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

  // Exclude service lines (printing setup fee) from the product summary —
  // same is_service rule as the order-lookup route.
  const goods = (order.items || []).filter(
    (i: any) => i && i.product_handle !== "print-setup"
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
    status: mapped.status,
    order_number: number,
    customer_name:
      order.shipping_address?.first_name || order.customer?.first_name || null,
    track_url: buildTrackUrl(order.id),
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
    currency_code: order.currency_code || null,
    refund_amount: refundAmount,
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
