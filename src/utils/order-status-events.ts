/**
 * Shared event → status mapping for the customer-facing order-status
 * notifications (subscribers/order-status-sms.ts + order-status-email.ts).
 *
 * The four Medusa events carry DIFFERENT ids:
 *   order.fulfillment_created  → { order_id, fulfillment_id }   → "processing"
 *   shipment.created           → { id: fulfillmentId, no_notification } → "shipped"
 *   delivery.created           → { id: fulfillmentId, no_notification } → "delivered"
 *   order.canceled             → { id: orderId }                → "canceled"
 *
 * ⚠ shipment/delivery give a FULFILLMENT id. Order ↔ fulfillment is a module
 * LINK, not a column, so `query.graph({ entity: "order", filters: { fulfillments: { id } } })`
 * throws "Trying to query by not existing property Order.fulfillments" — which
 * is exactly what silently killed every shipped/delivered SMS + email in prod
 * until 2026-09-12. Resolve from the fulfillment side (`fulfillment.order`)
 * instead, then load the order by id.
 *
 * Lives in utils/ on purpose: anything in src/subscribers/ is loaded AS a
 * subscriber and a bare helper there crashes boot.
 */

export type OrderStatusEvent =
  | "processing"
  | "ready_for_pickup"
  | "shipped"
  | "delivered"
  | "canceled"
  | "refunded"

/**
 * Our own event (not Medusa's), emitted by the stage sync when an operator
 * marks a PICKUP order ready (customer self-pickup, 2026-09-22). Medusa has no
 * native "ready for collection" state, so nothing else would tell the
 * customer to come. Data: `{ id: orderId }`.
 */
export const READY_FOR_PICKUP_EVENT = "pg.order.ready_for_pickup"

/**
 * Our own event, emitted by `POST /admin/pg/orders/:id/refund` (Issue Refund
 * on a DELIVERED order) once Paystack accepted the refund. Data:
 * `{ id: orderId, amount }` — `amount` is THIS refund, not the running total,
 * so a second partial refund reports its own figure.
 *
 * ⚠ Cancel Order does NOT emit it: a cancel-with-refund tells the customer
 * once, through the `order.canceled` message, which carries the refunded
 * amount (user decision 2026-09-28 — one combined message, not two).
 */
export const REFUNDED_EVENT = "pg.order.refunded"

/** Every event the order-status SMS + email subscribers listen to. */
export const ORDER_STATUS_EVENTS = [
  "order.fulfillment_created",
  READY_FOR_PICKUP_EVENT,
  "shipment.created",
  "delivery.created",
  "order.canceled",
  REFUNDED_EVENT,
]

export type StatusEventData = {
  id?: string
  order_id?: string
  no_notification?: boolean
  /** REFUNDED_EVENT only: the amount this refund returned. */
  amount?: number
}

export type OrderLookup =
  | { kind: "order"; id: string }
  | { kind: "fulfillment"; id: string }

export type ResolvedStatusEvent = { status: OrderStatusEvent; lookup: OrderLookup }

export function resolveStatusEvent(
  eventName: string,
  data: StatusEventData
): ResolvedStatusEvent | null {
  switch (eventName) {
    case "order.fulfillment_created":
      return data.order_id
        ? { status: "processing", lookup: { kind: "order", id: data.order_id } }
        : null
    case "shipment.created":
      return data.id
        ? { status: "shipped", lookup: { kind: "fulfillment", id: data.id } }
        : null
    case "delivery.created":
      return data.id
        ? { status: "delivered", lookup: { kind: "fulfillment", id: data.id } }
        : null
    case READY_FOR_PICKUP_EVENT:
      return data.id
        ? { status: "ready_for_pickup", lookup: { kind: "order", id: data.id } }
        : null
    case "order.canceled":
      return data.id ? { status: "canceled", lookup: { kind: "order", id: data.id } } : null
    case REFUNDED_EVENT:
      return data.id ? { status: "refunded", lookup: { kind: "order", id: data.id } } : null
    default:
      return null
  }
}

/**
 * The refund figure a status message should state, shared by the SMS and
 * email twins so the two channels can never quote different amounts.
 *
 *   refunded → the amount on the event (this refund only).
 *   canceled → the order's refunded total, read off the payment collection
 *              (completed-collection-first, the same pick as the cancel route
 *              and the admin order detail) so it is right whatever cancelled
 *              the order. The cancel route refunds BEFORE it cancels, so the
 *              figure is already there when `order.canceled` fires.
 *   anything else, or nothing refunded → null (the message omits the line).
 */
export function notifiedRefundAmount(
  status: OrderStatusEvent,
  data: StatusEventData,
  collections: { status?: string | null; refunded_amount?: unknown }[] | null | undefined
): number | null {
  if (status === "refunded") {
    const amount = Number(data.amount)
    return Number.isFinite(amount) && amount > 0 ? amount : null
  }
  if (status === "canceled") {
    const list = collections ?? []
    const collection = list.find((c) => c?.status === "completed") ?? list[0] ?? null
    const refunded = Number(collection?.refunded_amount ?? 0)
    return Number.isFinite(refunded) && refunded > 0 ? refunded : null
  }
  return null
}

/** Minimal shape of Medusa's remote query we depend on (keeps tests mock-light). */
type GraphQuery = {
  graph: (args: {
    entity: string
    filters: Record<string, unknown>
    fields: string[]
  }) => Promise<{ data: any[] }>
}

/** Order id for a lookup, or null when the fulfillment has no linked order. */
export async function resolveOrderId(query: GraphQuery, lookup: OrderLookup): Promise<string | null> {
  if (lookup.kind === "order") return lookup.id
  const { data } = await query.graph({
    entity: "fulfillment",
    filters: { id: lookup.id },
    fields: ["id", "order.id"],
  })
  return data?.[0]?.order?.id ?? null
}
