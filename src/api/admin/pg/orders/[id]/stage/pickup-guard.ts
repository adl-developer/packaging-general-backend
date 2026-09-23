import type { OrderStage } from "../../../../../../modules/order-ops/models/order-assignment"
import type { FulfillmentMethod } from "../../../../../../utils/pickup"

/**
 * Which stages make sense for which fulfilment method (customer self-pickup,
 * 2026-09-22). A pickup order has no courier leg, so the three delivery
 * stages are refused for it; a delivery order is never "ready for pickup".
 *
 * Everything else (new, in_progress, delivered, cancelled) is shared — pickup
 * orders finish on `delivered`, which the portal labels "Collected".
 *
 * The stage route is otherwise deliberately permissive (any stage → any
 * stage, so mis-clicks can be undone); this only removes moves that would send
 * the customer the wrong message ("your order is on its way" to someone who
 * is coming to collect it).
 */
const DELIVERY_ONLY: ReadonlySet<OrderStage> = new Set([
  "ready_for_delivery",
  "scheduled",
  "in_transit",
])

export type StageCheck = { allowed: true } | { allowed: false; reason: string }

export function checkStageForMethod(
  method: FulfillmentMethod,
  stage: OrderStage
): StageCheck {
  if (method === "pickup" && DELIVERY_ONLY.has(stage)) {
    return {
      allowed: false,
      reason:
        "This is a pickup order, so it isn't delivered. Mark it Ready for Pickup instead.",
    }
  }
  if (method === "delivery" && stage === "ready_for_pickup") {
    return {
      allowed: false,
      reason:
        "This order is for delivery, not pickup. Mark it Ready for Delivery instead.",
    }
  }
  return { allowed: true }
}
