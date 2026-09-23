/**
 * Pure decision: may a bare "cancelled" STAGE MOVE cancel THIS order right now?
 *
 * ⚠ WHY THIS EXISTS — DO NOT REMOVE AS REDUNDANT WITH THE /cancel ROUTE.
 *
 * Cancelling an order that still holds captured money is a money decision:
 * someone has to choose full refund, partial refund, or none, and say why. The
 * Cancel Order dialog asks exactly that and posts to
 * `POST /admin/pg/orders/:id/cancel`, which refunds explicitly, writes the
 * audit trail, and holds a single-writer claim while it does.
 *
 * `POST /admin/pg/orders/:id/stage` asks none of it — it is a one-click stage
 * chip. Letting it cancel a PAID order would move (or strand) money with no
 * amount, no note and no idempotency, so it is refused here and the operator
 * is sent to the dialog. UNPAID orders are unaffected: cancelling those
 * touches no payment provider, and at least one real order in this database
 * has no payment at all.
 *
 * This guard lives beside `syncMedusaToStage` rather than in one route handler
 * so every current and future caller of the sync inherits it. The /cancel
 * route opts out explicitly (`refundSettled`) once it has dealt with the money
 * itself — that opt-out is the ONLY sanctioned way past this.
 *
 * ⚠ Historical note: this used to be an off-switch keyed off
 * `PG_ENABLE_ORDER_REFUNDS`, because the refund path had three verified
 * defects (Medusa's implicit refund inside `cancelOrderWorkflow`, the Paystack
 * major/minor unit bug, and no idempotency). All three are fixed — see
 * `src/workflows/cancel-order-no-refund.ts`, `scripts/patch-paystack-rounding.mjs`
 * and `modules/order-ops/models/order-cancellation.ts` respectively — so the
 * env flag is gone. The guard itself is not a leftover of that: it is the
 * standing rule that a stage chip is not a refund control.
 */

export type CancelGuardInput = {
  /** Total captured across the order's payment collections, in major units. */
  capturedAmount: number
  /** Total already refunded across those collections, in major units. */
  refundedAmount: number
}

export type CancelDecision =
  | { allowed: true }
  | { allowed: false; reason: string }

/** Currency rounding noise must not read as outstanding money. */
const EPSILON = 0.005

export const CANCEL_BLOCKED_CAPTURED =
  "This order has been paid, so cancelling it is a refund decision. Open the " +
  "order and use Cancel Order, which lets you choose a full, partial or no " +
  "refund, records the reason, and moves the stage for you."

export const CANCEL_BLOCKED_UNREADABLE =
  "This order's payment figures could not be read, so we cannot tell whether " +
  "cancelling would move money. Cancelling is blocked rather than guessed. " +
  "Open the order and check its payment details."

export function checkOrderCancelAllowed(
  input: CancelGuardInput
): CancelDecision {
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
