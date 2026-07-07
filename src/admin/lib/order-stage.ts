/**
 * Stage constants for the admin UI. Deliberately duplicated from
 * src/modules/order-ops/models/order-assignment.ts — the admin bundle must
 * not import server-side model code. Keep the two lists in sync.
 */
export const ORDER_STAGES = [
  "new",
  "in_progress",
  "ready_for_delivery",
  "delivered",
  "cancelled",
] as const

export type OrderStage = (typeof ORDER_STAGES)[number]

export const STAGE_LABELS: Record<OrderStage, string> = {
  new: "New",
  in_progress: "In Progress",
  ready_for_delivery: "Ready for Delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
}

export const STAGE_COLORS: Record<
  OrderStage,
  "blue" | "orange" | "purple" | "green" | "red" | "grey"
> = {
  new: "blue",
  in_progress: "orange",
  ready_for_delivery: "purple",
  delivered: "green",
  cancelled: "red",
}

/** Forward transitions offered as the primary action button. */
export const NEXT_STAGE: Partial<Record<OrderStage, OrderStage>> = {
  new: "in_progress",
  in_progress: "ready_for_delivery",
  ready_for_delivery: "delivered",
}

export type OrderAssignmentDTO = {
  id: string
  order_id: string
  assigned_to_id: string | null
  assigned_to_name: string | null
  claimed_at: string | null
  stage: OrderStage
}

export type OrderActivityDTO = {
  id: string
  order_id: string
  type: "created" | "claimed" | "stage_changed" | "note"
  actor_id: string | null
  actor_name: string | null
  detail: string | null
  created_at: string
}

export type OrderOpsResponse = {
  assignment: OrderAssignmentDTO
  activities: OrderActivityDTO[]
}
