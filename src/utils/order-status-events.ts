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

/**
 * Our own event (not Medusa's), emitted by the stage sync when an operator
 * marks a PICKUP order ready (customer self-pickup, 2026-09-22). Medusa has no
 * native "ready for collection" state, so nothing else would tell the
 * customer to come. Data: `{ id: orderId }`.
 */
export const READY_FOR_PICKUP_EVENT = "pg.order.ready_for_pickup"

/** Every event the order-status SMS + email subscribers listen to. */
export const ORDER_STATUS_EVENTS = [
  "order.fulfillment_created",
  READY_FOR_PICKUP_EVENT,
  "shipment.created",
  "delivery.created",
  "order.canceled",
]

export type StatusEventData = {
  id?: string
  order_id?: string
  no_notification?: boolean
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
    default:
      return null
  }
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
