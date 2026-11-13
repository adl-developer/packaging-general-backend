import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { refundPaymentWorkflow } from "@medusajs/medusa/core-flows"
import { z } from "zod"
import { EMAIL_MODULE } from "../../../../../../modules/email"
import type EmailModuleService from "../../../../../../modules/email/service"
import { ORDER_OPS_MODULE } from "../../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../../modules/order-ops/service"
import { formatOrderNumber } from "../../../../../../utils/order-number"
import { paystackAvailableBalance } from "../../../../../../utils/paystack-balance"
import { adminAndSuperAdminEmails } from "../../../../../../utils/admin-recipients"
import { resolveActor } from "../../../helpers"
import { parseSuperAdminEmails, resolveRole, roleAtLeast } from "../../../roles"
import { syncMedusaToStage } from "../stage/medusa-sync"
import { executeRefund } from "./execute-refund"
import { planRefund } from "./refund-guard"

const bodySchema = z.object({
  mode: z.enum(["full", "partial", "none"]),
  amount: z.number().optional(),
  note: z.string().trim().min(1),
})

/**
 * Cancel an order, optionally refunding through Paystack.
 *
 * ORDER OF OPERATIONS — validate → record intent → refund → cancel.
 * The failure modes are asymmetric:
 *   refund fails                  → order intact, staff retry. Recoverable.
 *   cancel fails after refunding  → money back on a live order. Visible, and
 *                                   we alert on it.
 *   cancel first, refund fails    → customer has NO order and NO money, with
 *                                   nothing recording it. Unacceptable.
 *
 * ⚠ This is the ONE route in the portal with a real API-side permission.
 * Tab-hiding elsewhere is usability, not access control.
 *
 * ⚠ LIVE since 2026-08-10. It was parked behind `PG_ENABLE_ORDER_REFUNDS`
 * pending three verified defects on the money path; all three are now fixed,
 * each in a different place, and each fix is load-bearing for this route:
 *
 *   1. Medusa's `cancelOrderWorkflow` refunded every captured payment as a
 *      side effect of cancelling, overriding the operator's choice for
 *      "partial" and "none" with no activity row recording it.
 *      → `workflows/cancel-order-no-refund.ts` (that workflow, minus the step).
 *   2. The Paystack plugin sent refunds in MAJOR units while charges use MINOR
 *      units, paying out ~1% of the intended amount while recording the full
 *      figure. → `scripts/patch-paystack-rounding.mjs` (build-time patch; its
 *      warning output is release-blocking).
 *   3. No idempotency — concurrent requests could each issue a refund.
 *      → the `order_cancellation` claim below, whose unique index is the lock.
 *
 * Removing or weakening ANY of the three re-opens a money bug.
 *
 * ⚠ NOT YET VERIFIED AGAINST LIVE PAYSTACK. The unit maths, the workflow
 * composition and the claim are all covered by tests and a typecheck, but no
 * refund has been put through a real Paystack transaction since the fixes. Do
 * that once, on a small test-mode amount, and check the Paystack dashboard
 * shows the SAME figure the activity log records — that is the assertion the
 * major/minor unit bug would fail.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const parsed = bodySchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({
      message: "mode must be full, partial or none, and a note is required.",
    })
    return
  }
  const { mode, amount, note } = parsed.data

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
  const actor = await resolveActor(req)

  // ── Permission ─────────────────────────────────────────────────────────
  const { data: actorUsers } = await query.graph({
    entity: "user",
    filters: { id: actor.id ?? "" },
    fields: ["id", "email", "metadata"],
  })
  const actorUser = actorUsers?.[0]
  const role = resolveRole(
    actorUser?.email ?? null,
    (actorUser?.metadata as Record<string, unknown> | null) ?? null,
    parseSuperAdminEmails(process.env.SUPER_ADMIN_EMAILS)
  )
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({
      message: "Cancelling orders and issuing refunds requires an admin role.",
    })
    return
  }

  // ── Load current money state ───────────────────────────────────────────
  const {
    data: [order],
  } = await query.graph({
    entity: "order",
    filters: { id: req.params.id },
    fields: [
      "id",
      "status",
      "display_id",
      "custom_display_id",
      "created_at",
      "currency_code",
      "payment_collections.id",
      "payment_collections.status",
      "payment_collections.captured_amount",
      "payment_collections.refunded_amount",
      "payment_collections.payments.id",
      "payment_collections.payments.canceled_at",
      "payment_collections.payments.data",
    ],
  })
  if (!order) {
    res.status(404).json({ message: "Order not found" })
    return
  }

  const collections = order.payment_collections ?? []
  const collection =
    collections.find((c: any) => c?.status === "completed") ?? collections[0] ?? null
  const payment = collection?.payments?.find((p: any) => !p?.canceled_at) ?? null

  // Re-read immediately before planning: the amount must never be trusted
  // from the page that rendered the dialog.
  const plan = planRefund({
    mode,
    requested: amount,
    captured: Number(collection?.captured_amount ?? 0),
    alreadyRefunded: Number(collection?.refunded_amount ?? 0),
    alreadyCanceled: order.status === "canceled",
  })
  if (!plan.ok) {
    res.status(400).json({ message: plan.reason })
    return
  }

  const reference =
    (payment?.data as Record<string, any> | null)?.paystackTxRef ?? null
  const orderNumber = formatOrderNumber(order)

  // ── Claim → intent → refund → outcome ──────────────────────────────────
  // Shared with `POST …/refund` (2026-09-17) — see `execute-refund.ts` for
  // the claim-as-lock, the intent row and the release-only-if-nothing-moved
  // rule. On a refund failure the order is deliberately left ALIVE: a failed
  // refund must stay retryable rather than leaving a cancelled order with
  // money held.
  const refund = await executeRefund(
    {
      orderOps,
      runRefund: (input) => refundPaymentWorkflow(req.scope).run({ input }),
      describeError: (e) =>
        e instanceof MedusaError ? e.message : "The refund could not be completed.",
      availableBalance: () =>
        paystackAvailableBalance(order.currency_code ?? "GHS"),
    },
    {
      orderId: order.id,
      paymentId: payment?.id ?? null,
      mode,
      amount: plan.amount,
      note,
      actor,
      reference,
    }
  )
  if (!refund.ok) {
    res.status(refund.status).json({ message: refund.message })
    return
  }
  const claim = { id: refund.claimId }

  // ── Cancel ─────────────────────────────────────────────────────────────
  // Reuses the existing stage sync, which already cancels un-shipped
  // fulfillments first and refuses to cancel a shipped order.
  const assignment = await orderOps.ensureAssignment(order.id)
  try {
    await orderOps.updateOrderAssignments({
      id: assignment.id,
      stage: "cancelled",
    })
    // `refundSettled` skips the stage-route money guard and nothing else —
    // this route has just decided and recorded what happens to the money, so
    // the guard's "send them to the Cancel Order dialog" answer is already
    // satisfied. See `stage/cancel-guard.ts`.
    await syncMedusaToStage(req.scope, order.id, "cancelled", actor.id, {
      refundSettled: true,
    })
  } catch (e) {
    await orderOps.updateOrderAssignments({
      id: assignment.id,
      stage: assignment.stage,
    })
    const failureReason = e instanceof Error ? e.message : "unknown error"

    // ⚠ Claim disposal is decided by whether MONEY MOVED, not by whether the
    // request failed. A refund that succeeded and a cancel that didn't is the
    // one state a retry must never be allowed to re-enter — retrying would
    // refund again on top. It keeps its row (terminal) and raises an alert.
    // Nothing-moved failures release the claim so the operator can retry.
    if (plan.amount !== null) {
      await orderOps.settleCancellation(claim.id, "cancel_failed_after_refund")
    } else {
      await orderOps.releaseCancellation(claim.id)
    }

    await orderOps.createOrderActivities({
      order_id: order.id,
      type: "cancel_failed_after_refund",
      actor_id: actor.id,
      actor_name: actor.name,
      detail:
        plan.amount !== null
          ? `⚠ ${plan.amount.toFixed(2)} WAS REFUNDED but the order could not be cancelled: ${failureReason}`
          : failureReason,
    })

    // Staff alert — ONLY when a refund actually succeeded. A refund-side
    // failure never reaches this branch (it returns earlier), so `plan.amount
    // !== null` here always means "money moved and the order didn't cancel".
    // Wrapped in its own try/catch: a mail failure must never mask the
    // original cancellation error or throw out of this handler.
    if (plan.amount !== null) {
      try {
        const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE)
        // Every Admin + Super Admin as well as EMAIL_ADMIN_RECIPIENT
        // (2026-10-08). A failed lookup still sends to EMAIL_ADMIN_RECIPIENT.
        const admins = await adminAndSuperAdminEmails(query).catch(
          () => [] as string[]
        )
        await emailSvc.sendCancelFailedAfterRefundAlert({
          also_to: admins,
          order_id: order.id,
          order_number: orderNumber,
          refunded_amount: plan.amount,
          currency_code: order.currency_code ?? null,
          reason: failureReason,
          actor_name: actor.name,
        })
      } catch (mailErr) {
        // Never let a logging failure compound a mail failure that is
        // already deliberately not allowed to compound the cancellation
        // failure — this must fall through to the response below no matter
        // what happens here.
        try {
          const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
          logger?.error?.(
            `[cancel] failed to send cancel-failed-after-refund alert for order ${order.id}: ${
              mailErr instanceof Error ? mailErr.message : mailErr
            }`
          )
        } catch {
          // Swallow — see above.
        }
      }
    }

    res.status(400).json({
      message:
        plan.amount !== null
          ? `The refund succeeded but the order could not be cancelled: ${
              e instanceof MedusaError ? e.message : "unknown error"
            }. The order is still active. Resolve it manually.`
          : e instanceof MedusaError
            ? e.message
            : "The order could not be cancelled.",
    })
    return
  }

  await orderOps.settleCancellation(claim.id, "completed")

  await orderOps.createOrderActivities({
    order_id: order.id,
    type: "cancelled",
    actor_id: actor.id,
    actor_name: actor.name,
    detail: note,
  })

  res.json({ ok: true, refunded: plan.amount })
}
