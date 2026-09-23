/**
 * The tracking page's step for an order — 0 Received, 1 In Production,
 * 2 Ready for Delivery / Ready for Pickup, 3 Delivered / Collected.
 *
 * ⚠ Derived from the order's FULFILLMENTS, not `order.fulfillment_status`:
 * that field is computed only inside Medusa's own get-order-detail workflow
 * (`getLastFulfillmentStatus`) and comes back `undefined` from `query.graph`,
 * which is what this route uses. Reading it left every order's tracking page
 * stuck on "Order Received" no matter how far it had got (found in the
 * self-pickup E2E, 2026-09-23).
 *
 * Same precedence as Medusa's helper: delivered beats shipped beats created;
 * cancelled fulfillments are ignored.
 *
 * Pickup orders have no courier leg, so "shipped" never happens to them; their
 * step 2 comes from the order-ops stage the operator set (ready_for_pickup).
 */
export type StepFulfillment = {
  shipped_at?: string | Date | null
  delivered_at?: string | Date | null
  canceled_at?: string | Date | null
}

export function currentStepFor(
  fulfillments: readonly (StepFulfillment | null | undefined)[] | null | undefined,
  method: "delivery" | "pickup" = "delivery",
  opsStage: string | null = null
): number {
  const live = (fulfillments ?? []).filter(
    (f): f is StepFulfillment => !!f && !f.canceled_at
  )
  if (live.length && live.every((f) => !!f.delivered_at)) return 3
  if (method === "pickup") {
    if (opsStage === "ready_for_pickup") return 2
    return live.length ? 1 : 0
  }
  if (live.some((f) => !!f.shipped_at || !!f.delivered_at)) return 2
  return live.length ? 1 : 0
}
