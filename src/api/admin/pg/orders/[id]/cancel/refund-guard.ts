/**
 * Pure validation for the cancel/refund route.
 *
 * The single invariant that matters: TOTAL REFUNDED CAN NEVER EXCEED CAPTURED.
 * That ceiling is also what makes a double-clicked full refund fail safely —
 * the second attempt cannot fit under it. Medusa's refundPaymentWorkflow
 * validates a similar bound; this exists so the operator gets a specific,
 * readable reason instead of a workflow error, and so the rule is testable
 * without a container.
 */
export type RefundMode = "full" | "partial" | "none"

export type RefundPlanInput = {
  mode: RefundMode
  requested?: number
  captured: number
  alreadyRefunded: number
  alreadyCanceled: boolean
}

export type RefundPlan =
  | { ok: true; amount: number | null }
  | { ok: false; reason: string }

/** Currency rounding noise must not block a legitimate full refund. */
const EPSILON = 0.005

export function planRefund(input: RefundPlanInput): RefundPlan {
  if (input.alreadyCanceled) {
    return { ok: false, reason: "This order is already cancelled." }
  }

  const remaining = input.captured - input.alreadyRefunded

  if (input.mode === "none") {
    return { ok: true, amount: null }
  }

  if (input.captured <= 0) {
    return {
      ok: false,
      reason: "No captured payment on this order — nothing to refund.",
    }
  }

  if (remaining <= EPSILON) {
    return {
      ok: false,
      reason: "This payment has already been fully refunded.",
    }
  }

  if (input.mode === "full") {
    return { ok: true, amount: remaining }
  }

  const requested = input.requested
  if (typeof requested !== "number" || !Number.isFinite(requested)) {
    return { ok: false, reason: "Enter a refund amount." }
  }
  if (requested <= 0) {
    return { ok: false, reason: "Refund amount must be greater than zero." }
  }
  if (requested > remaining + EPSILON) {
    return {
      ok: false,
      reason: `Refund amount exceeds the ${remaining.toFixed(2)} still available to refund.`,
    }
  }
  return { ok: true, amount: requested }
}
