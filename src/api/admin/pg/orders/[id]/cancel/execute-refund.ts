import type { RefundMode } from "./refund-guard"

/**
 * The money-moving half shared by `POST …/cancel` and `POST …/refund`
 * (2026-09-17: Issue Refund on a DELIVERED order, which Medusa refuses to
 * cancel). Extracted from the cancel route so the three load-bearing fixes
 * described there — the claim-as-lock, intent-before-Paystack, and
 * release-only-when-nothing-moved — exist in exactly one place.
 *
 * ORDER OF OPERATIONS: claim → record intent → refund → record outcome.
 *
 *   claim refused          → 409, nothing touched.
 *   no payment to refund   → claim released, 400. Safe to retry.
 *   Paystack refused       → `refund_failed` row, claim released, 400. Safe
 *                            to retry (no money moved).
 *   refund succeeded       → `refunded` row; the claim is HELD and returned —
 *                            the caller decides its fate (cancel keeps it as
 *                            the terminal record; refund-only releases it so
 *                            a later partial refund is possible, the
 *                            captured − refunded ceiling still bounding it).
 *
 * ⚠ A refund that TIMED OUT rather than being refused cannot be told apart
 * from a refusal here — Paystack may still have processed it. The
 * `refund_initiated` row is deliberately kept in that case, and is what an
 * operator checks against the Paystack dashboard before retrying.
 *
 * Dependencies are injected (no container) so this is unit-testable: the
 * cancel route never had route-level tests of its money path before this.
 */
export type RefundActor = { id: string | null; name: string }

export type RefundOps = {
  claimCancellation(input: {
    order_id: string
    mode: string
    amount: number | null
    actor_id: string | null
    actor_name: string | null
    reference: string | null
  }): Promise<{ id: string } | null>
  releaseCancellation(id: string): Promise<void>
  createOrderActivities(input: {
    order_id: string
    type: "refund_initiated" | "refund_failed" | "refunded"
    actor_id: string | null
    actor_name: string | null
    detail: string
  }): Promise<unknown>
}

export type RefundWorkflowRunner = (input: {
  payment_id: string
  amount: number
  created_by?: string
  note: string
}) => Promise<unknown>

export type ExecuteRefundInput = {
  orderId: string
  paymentId: string | null
  mode: RefundMode
  /** From `planRefund` — null means "no money moves" (cancel-only). */
  amount: number | null
  note: string
  actor: RefundActor
  reference: string | null
}

export type ExecuteRefundResult =
  | { ok: true; claimId: string; refunded: number | null }
  | { ok: false; status: 400 | 409; message: string }

export const CLAIM_CONFLICT_MESSAGE =
  "This order is already being cancelled or refunded, or has been already. Reload the order to see where it got to."

export const INSUFFICIENT_BALANCE_MESSAGE =
  "The refund could not be completed because you have insufficient funds in your account. Fund your account and try again."

/**
 * The message off a thrown workflow error. Medusa's workflow runner does not
 * always rethrow an `Error` instance, so `instanceof Error` alone logged
 * "Unknown refund error" for every Paystack refusal.
 */
function errorText(e: unknown): string {
  if (e instanceof Error) return e.message
  const message = (e as { message?: unknown } | null)?.message
  return typeof message === "string" && message ? message : "Unknown refund error"
}

export async function executeRefund(
  deps: {
    orderOps: RefundOps
    runRefund: RefundWorkflowRunner
    /** Turns a thrown workflow error into the operator-facing message. */
    describeError?: (e: unknown) => string
    /**
     * Paystack's available balance in major units, or null if unknown. Read
     * only after a refund fails: Paystack pays refunds from this balance, so
     * one smaller than the refund is the reason the operator needs to see.
     */
    availableBalance?: () => Promise<number | null>
  },
  input: ExecuteRefundInput
): Promise<ExecuteRefundResult> {
  const { orderOps, runRefund } = deps
  const { orderId, paymentId, mode, amount, note, actor, reference } = input

  // ── Claim the order BEFORE touching Paystack ───────────────────────────
  // ⚠ THE INSERT IS THE LOCK. `planRefund` cannot stop a CONCURRENT
  // duplicate — two requests read the same pre-refund figures and both pass —
  // so a single-writer claim on a unique index is what stops the second
  // Paystack refund. See `modules/order-ops/models/order-cancellation.ts`.
  const claim = await orderOps.claimCancellation({
    order_id: orderId,
    mode,
    amount,
    actor_id: actor.id,
    actor_name: actor.name,
    reference,
  })
  if (!claim) {
    return { ok: false, status: 409, message: CLAIM_CONFLICT_MESSAGE }
  }

  if (amount === null) {
    return { ok: true, claimId: claim.id, refunded: null }
  }

  // ── Record intent BEFORE touching Paystack ─────────────────────────────
  // If the process dies mid-call this is the only trail pointing at the exact
  // transaction, so it must be written first, not after.
  await orderOps.createOrderActivities({
    order_id: orderId,
    type: "refund_initiated",
    actor_id: actor.id,
    actor_name: actor.name,
    detail: `${mode} refund of ${amount.toFixed(2)} (Paystack ref ${reference ?? "unknown"}): ${note}`,
  })

  if (!paymentId) {
    // Nothing moved — let go of the claim rather than locking the order out
    // of a corrected attempt.
    await orderOps.releaseCancellation(claim.id)
    return {
      ok: false,
      status: 400,
      message: "No captured payment on this order, so there is nothing to refund.",
    }
  }

  // ── Refund ─────────────────────────────────────────────────────────────
  try {
    await runRefund({
      payment_id: paymentId,
      amount,
      created_by: actor.id ?? undefined,
      note,
    })
  } catch (e) {
    const balance = deps.availableBalance
      ? await deps.availableBalance().catch(() => null)
      : null
    const insufficient = balance !== null && balance < amount

    await orderOps.createOrderActivities({
      order_id: orderId,
      type: "refund_failed",
      actor_id: actor.id,
      actor_name: actor.name,
      detail: insufficient
        ? `Insufficient Paystack balance (${balance.toFixed(2)} available, ${amount.toFixed(2)} needed): ${errorText(e)}`
        : errorText(e),
    })
    // No money moved (Paystack refused), so a corrected retry must not be
    // locked out. See the header for the one case this cannot distinguish.
    await orderOps.releaseCancellation(claim.id)
    return {
      ok: false,
      status: 400,
      message: insufficient
        ? INSUFFICIENT_BALANCE_MESSAGE
        : deps.describeError
          ? deps.describeError(e)
          : "The refund could not be completed.",
    }
  }

  await orderOps.createOrderActivities({
    order_id: orderId,
    type: "refunded",
    actor_id: actor.id,
    actor_name: actor.name,
    detail: `${amount.toFixed(2)} refunded`,
  })

  return { ok: true, claimId: claim.id, refunded: amount }
}
