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
import { resolveActor } from "../../../helpers"
import { parseSuperAdminEmails, resolveRole, roleAtLeast } from "../../../roles"
import { syncMedusaToStage } from "../stage/medusa-sync"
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
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  // ⚠ SAFETY GATE: This route is parked pending three verified defects:
  // 1. cancelOrderWorkflow issues its own refund of all captured payments, so
  //    mode:"none" still refunds in full and mode:"partial" gets topped up to
  //    full — neither recorded in the order activity log.
  // 2. The Paystack plugin sends refunds in major units (cedis) while charges
  //    use minor units (pesewas), resulting in ~1% of the intended amount paid
  //    out while the system records the full figure.
  // 3. There is no idempotency, so concurrent requests can both issue a refund.
  //
  // The mode:"none" path reaches cancel BEFORE writing any activity row, so
  // an unapplied migration is NOT a safe park — an explicit off-switch is.
  // DO NOT turn on PG_ENABLE_ORDER_REFUNDS until all three defects are
  // resolved. See docs/superpowers/specs/2026-07-31-admin-medusa-wiring-design.md.
  if (process.env.PG_ENABLE_ORDER_REFUNDS !== "true") {
    res.status(503).json({
      message: "Order cancellation and refunds are disabled pending fixes to refund handling. Please cancel via the Medusa admin in the meantime.",
    })
    return
  }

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
  const orderNumber = formatOrderNumber(order.display_id, order.created_at, order.id)

  // ── Record intent BEFORE touching Paystack ─────────────────────────────
  // If the process dies mid-call this is the only trail pointing at the exact
  // transaction, so it must be written first, not after.
  if (plan.amount !== null) {
    await orderOps.createOrderActivities({
      order_id: order.id,
      type: "refund_initiated",
      actor_id: actor.id,
      actor_name: actor.name,
      detail: `${mode} refund of ${plan.amount.toFixed(2)} — Paystack ref ${reference ?? "unknown"} — ${note}`,
    })
  }

  // ── Refund ─────────────────────────────────────────────────────────────
  if (plan.amount !== null) {
    if (!payment?.id) {
      res.status(400).json({
        message: "No captured payment on this order — nothing to refund.",
      })
      return
    }
    try {
      await refundPaymentWorkflow(req.scope).run({
        input: {
          payment_id: payment.id,
          amount: plan.amount,
          created_by: actor.id ?? undefined,
          note,
        },
      })
    } catch (e) {
      await orderOps.createOrderActivities({
        order_id: order.id,
        type: "refund_failed",
        actor_id: actor.id,
        actor_name: actor.name,
        detail: e instanceof Error ? e.message : "Unknown refund error",
      })
      const message =
        e instanceof MedusaError ? e.message : "The refund could not be completed."
      // The order is deliberately left ALIVE — a failed refund must stay
      // retryable rather than leaving a cancelled order with money held.
      res.status(400).json({ message })
      return
    }

    await orderOps.createOrderActivities({
      order_id: order.id,
      type: "refunded",
      actor_id: actor.id,
      actor_name: actor.name,
      detail: `${plan.amount.toFixed(2)} refunded`,
    })
  }

  // ── Cancel ─────────────────────────────────────────────────────────────
  // Reuses the existing stage sync, which already cancels un-shipped
  // fulfillments first and refuses to cancel a shipped order.
  const assignment = await orderOps.ensureAssignment(order.id)
  try {
    await orderOps.updateOrderAssignments({
      id: assignment.id,
      stage: "cancelled",
    })
    await syncMedusaToStage(req.scope, order.id, "cancelled", actor.id)
  } catch (e) {
    await orderOps.updateOrderAssignments({
      id: assignment.id,
      stage: assignment.stage,
    })
    const failureReason = e instanceof Error ? e.message : "unknown error"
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
        await emailSvc.sendCancelFailedAfterRefundAlert({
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
            }. The order is still active — resolve it manually.`
          : e instanceof MedusaError
            ? e.message
            : "The order could not be cancelled.",
    })
    return
  }

  await orderOps.createOrderActivities({
    order_id: order.id,
    type: "cancelled",
    actor_id: actor.id,
    actor_name: actor.name,
    detail: note,
  })

  res.json({ ok: true, refunded: plan.amount })
}
