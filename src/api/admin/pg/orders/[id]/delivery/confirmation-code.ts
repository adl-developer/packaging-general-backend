/**
 * Which stop Yango's handover code is for, from the claim status.
 *
 * We never set `skip_confirmation`, so Yango asks the courier for a code at
 * each stop and texts it to that stop's contact phone: the Business Location
 * phone at pickup, the customer at delivery. On the first real delivery
 * (2026-09-29) nobody received the pickup text and the rider could not
 * start, so the Delivery Setup banner now shows the code, read on demand
 * from `claims/confirmation_code` (which answers for the CURRENT stop only).
 *
 * null = no code to show: no courier yet, or the claim is finished/dead.
 */
export type ConfirmationStop = "pickup" | "delivery" | "return"

const STOP_BY_STATUS: Record<string, ConfirmationStop> = {
  performer_found: "pickup",
  pickup_arrived: "pickup",
  ready_for_pickup_confirmation: "pickup",
  pickuped: "delivery",
  delivery_arrived: "delivery",
  ready_for_delivery_confirmation: "delivery",
  pay_waiting: "delivery",
  returning: "return",
  return_arrived: "return",
  ready_for_return_confirmation: "return",
}

export function confirmationStop(
  status: string | null | undefined
): ConfirmationStop | null {
  return (status && STOP_BY_STATUS[status]) || null
}
