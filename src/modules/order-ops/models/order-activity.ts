import { model } from "@medusajs/framework/utils"

export const ACTIVITY_TYPES = [
  "created",
  "claimed",
  "stage_changed",
  "note",
  // Cancel/refund route (src/api/admin/pg/orders/[id]/cancel/route.ts) —
  // deliberately distinct from "stage_changed" so the money-moving steps are
  // individually queryable in the audit trail. "refund_initiated" is written
  // BEFORE Paystack is called; "cancel_failed_after_refund" is the one
  // operators must be able to find fast (it also triggers a staff email).
  "refund_initiated",
  "refund_failed",
  "refunded",
  "cancelled",
  "cancel_failed_after_refund",
] as const

export type ActivityType = (typeof ACTIVITY_TYPES)[number]

/**
 * Per-order audit timeline shown in the admin "Activity History" tab
 * (Figma 2246:4642): who did what, when. `detail` carries the free-text
 * note body or the stage transition ("in_progress → ready_for_delivery").
 */
const OrderActivity = model
  .define("order_activity", {
    id: model.id({ prefix: "ordact" }).primaryKey(),
    order_id: model.text(),
    type: model.enum([...ACTIVITY_TYPES]),
    actor_id: model.text().nullable(),
    actor_name: model.text().nullable(),
    detail: model.text().nullable(),
  })
  .indexes([{ on: ["order_id"] }])

export default OrderActivity
