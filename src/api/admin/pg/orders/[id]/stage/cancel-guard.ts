/**
 * Pure decision: may a "cancelled" stage move actually reach
 * `cancelOrderWorkflow` for THIS order right now?
 *
 * ⚠ WHY THIS EXISTS — DO NOT REMOVE AS REDUNDANT WITH THE /cancel ROUTE.
 *
 * `POST /admin/pg/orders/:id/cancel` is deliberately parked behind
 * `PG_ENABLE_ORDER_REFUNDS` (see that route's SAFETY GATE comment) because of
 * three verified defects on the money path:
 *   1. Medusa's `cancelOrderWorkflow` runs `refundCapturedPaymentsWorkflow`
 *      internally, so cancelling ALWAYS refunds every captured payment —
 *      whatever the caller asked for, and with no activity row recording it.
 *   2. The Paystack plugin sends refunds in MAJOR units while charges use
 *      MINOR units (~100× under-refund), and `refundPayment` is deliberately
 *      not covered by the build-time rounding patch.
 *   3. There is no idempotency — concurrent requests can each issue a refund.
 *
 * `syncMedusaToStage("cancelled")` calls the SAME `cancelOrderWorkflow`, so
 * the stage route was a second, ungated door onto exactly the money path the
 * /cancel route was parked for. This guard closes it for every current and
 * future caller of `syncMedusaToStage`, which is why it lives beside the sync
 * rather than in one route handler.
 *
 * Scope is deliberately narrow: only orders that actually hold captured money
 * are blocked. Cancelling an UNPAID order touches no payment provider, so it
 * keeps working exactly as before — at least one real order in this database
 * has no payment at all, and blocking that would be a regression.
 */

export type CancelGuardInput = {
  /** Total captured across the order's payment collections, in major units. */
  capturedAmount: number
  /** Total already refunded across those collections, in major units. */
  refundedAmount: number
  /** `PG_ENABLE_ORDER_REFUNDS === "true"` — see `orderRefundsEnabled`. */
  refundsEnabled: boolean
}

export type CancelDecision =
  | { allowed: true }
  | { allowed: false; reason: string }

/** Currency rounding noise must not read as outstanding money. */
const EPSILON = 0.005

export const CANCEL_BLOCKED_CAPTURED =
  "This order has a captured payment. Cancelling it here would make Medusa " +
  "refund that payment automatically, through a Paystack path with a known " +
  "amount bug and no audit trail, so it is disabled until PG_ENABLE_ORDER_REFUNDS " +
  "is switched on. Cancel and refund this order from the Medusa admin instead, " +
  "then move the stage here to match."

export const CANCEL_BLOCKED_UNREADABLE =
  "This order's payment figures could not be read, so we cannot tell whether " +
  "cancelling would trigger a refund. Cancelling is blocked rather than " +
  "guessed. Cancel this order from the Medusa admin and check its payments " +
  "there."

/**
 * The off-switch is opt-IN and exact-match: any value other than the literal
 * "true" (including "1", "TRUE", "yes" and unset) leaves refunds disabled.
 * Same contract as the /cancel route's gate — keep them identical.
 */
export function orderRefundsEnabled(raw: string | undefined): boolean {
  return raw === "true"
}

export function checkOrderCancelAllowed(
  input: CancelGuardInput
): CancelDecision {
  // Once the three refund defects are fixed and the flag is on, the /cancel
  // route governs refunds properly and this guard steps out of the way.
  if (input.refundsEnabled) {
    return { allowed: true }
  }

  const captured = Number(input.capturedAmount)
  const refunded = Number(input.refundedAmount)

  // Unreadable money state is treated as MONEY PRESENT. On a refund path the
  // safe default is refusing, not proceeding.
  if (!Number.isFinite(captured) || !Number.isFinite(refunded)) {
    return { allowed: false, reason: CANCEL_BLOCKED_UNREADABLE }
  }

  // Nothing captured (or everything already refunded) → cancelling moves no
  // money, so it stays available. This is the unpaid-order case.
  if (captured - refunded <= EPSILON) {
    return { allowed: true }
  }

  return { allowed: false, reason: CANCEL_BLOCKED_CAPTURED }
}
