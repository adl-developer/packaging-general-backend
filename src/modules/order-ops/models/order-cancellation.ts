import { model } from "@medusajs/framework/utils"

export const CANCELLATION_OUTCOMES = [
  /** Row claimed, nothing irreversible done yet. */
  "in_progress",
  /** Refund (if any) and cancellation both completed. */
  "completed",
  /** Refund failed; the order is deliberately still ALIVE and retryable. */
  "refund_failed",
  /** ⚠ Money moved but the order did not cancel — needs a human. */
  "cancel_failed_after_refund",
] as const

export type CancellationOutcome = (typeof CANCELLATION_OUTCOMES)[number]

/**
 * One row per order, claimed BEFORE any money moves.
 *
 * ⚠ THIS ROW IS THE IDEMPOTENCY KEY FOR THE REFUND PATH. Its unique index on
 * `order_id` is what makes a double-submitted (or double-clicked, or retried)
 * cancellation fail at the database rather than issue a second Paystack
 * refund. Two concurrent requests both reach the insert; exactly one wins, the
 * loser gets a unique-violation and is turned into a 409.
 *
 * `planRefund`'s captured-vs-refunded ceiling catches the SEQUENTIAL duplicate
 * (Medusa has recorded the first refund by then), but it cannot catch the
 * CONCURRENT one — both requests read the same pre-refund figures. Only a
 * single-writer claim can, which is why this exists rather than a check.
 *
 * Deliberately NOT a Redis lock: `locking-redis` is the configured provider,
 * so on a box without `REDIS_URL` (local dev) the lock is at best unreliable.
 * A money guard that quietly stops guarding is worse than none.
 *
 * A row is only released — deleted — when the attempt fails in a way that is
 * genuinely safe to retry (refund declined, nothing cancelled). The two
 * terminal states keep their row so a retry is refused and a human looks.
 */
const OrderCancellation = model
  .define("order_cancellation", {
    id: model.id({ prefix: "ordcxl" }).primaryKey(),
    order_id: model.text(),
    outcome: model.enum([...CANCELLATION_OUTCOMES]).default("in_progress"),
    /** "full" | "partial" | "none" — what the operator actually chose. */
    mode: model.text(),
    /** Major units (cedis). Null when mode is "none". */
    amount: model.number().nullable(),
    actor_id: model.text().nullable(),
    actor_name: model.text().nullable(),
    /** Paystack transaction reference, captured before the call. */
    reference: model.text().nullable(),
  })
  .indexes([{ on: ["order_id"], unique: true }])

export default OrderCancellation
