import { model } from "@medusajs/framework/utils"

/**
 * The simplified 5-stage fulfilment flow from the CMS Admin designs
 * (Figma page 2246:1359). Advisory — it does not drive Medusa's native
 * order/fulfillment state machine; native cancellation is mirrored into
 * `cancelled` by the order-ops-canceled subscriber.
 */
export const ORDER_STAGES = [
  "new",
  "in_progress",
  "ready_for_delivery",
  "delivered",
  "cancelled",
] as const

export type OrderStage = (typeof ORDER_STAGES)[number]

/** One row per order: who claimed it and which fulfilment stage it is in. */
const OrderAssignment = model
  .define("order_assignment", {
    id: model.id({ prefix: "ordasg" }).primaryKey(),
    order_id: model.text(),
    assigned_to_id: model.text().nullable(),
    assigned_to_name: model.text().nullable(),
    claimed_at: model.dateTime().nullable(),
    stage: model.enum([...ORDER_STAGES]).default("new"),
  })
  .indexes([{ on: ["order_id"], unique: true }])

export default OrderAssignment
