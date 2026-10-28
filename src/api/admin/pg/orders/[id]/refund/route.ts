import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { refundPaymentWorkflow } from "@medusajs/medusa/core-flows"
import { z } from "zod"
import { REFUNDED_EVENT } from "../../../../../../utils/order-status-events"
import { paystackAvailableBalance } from "../../../../../../utils/paystack-balance"
import { ORDER_OPS_MODULE } from "../../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../../modules/order-ops/service"
import { resolveActorRole } from "../../../helpers"
import { roleAtLeast } from "../../../roles"
import { executeRefund } from "../cancel/execute-refund"
import { planRefund } from "../cancel/refund-guard"

const bodySchema = z.object({
  mode: z.enum(["full", "partial"]),
  amount: z.number().optional(),
  note: z.string().trim().min(1),
})

/**
 * Refund a DELIVERED order without cancelling it ("Issue Refund",
 * 2026-09-17). Medusa refuses to cancel a shipped order, so until this route
 * a delivered order had no refund path at all.
 *
 * Same permission (admin role), same re-read of captured/refunded before
 * planning, same claim-as-lock and activity trail as `POST …/cancel` — all
 * of that lives in `cancel/execute-refund.ts` and is shared, not copied.
 *
 * ⚠ DELIVERED ONLY (user decision 2026-09-17). Everything earlier goes
 * through Cancel Order, which records the refund decision AND stops the
 * order; a refund-only on a live order would leave it moving with money
 * already returned.
 *
 * The claim row is RELEASED after a successful refund: there is no second
 * step that could fail after the money moved, and a later partial refund on
 * the same order must stay possible. The captured − refunded ceiling in
 * `planRefund` still bounds every attempt.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const parsed = bodySchema.safeParse(req.body ?? {})
  if (!parsed.success) {
    res.status(400).json({
      message: "mode must be full or partial, and a note is required.",
    })
    return
  }
  const { mode, amount, note } = parsed.data

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)

  // ── Permission ─────────────────────────────────────────────────────────
  const { actor, role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({
      message: "Issuing refunds requires an admin role.",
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

  const assignment = await orderOps.ensureAssignment(order.id)
  if (assignment.stage !== "delivered") {
    res.status(400).json({
      message:
        "Issue Refund is for delivered orders. Use Cancel Order for an order that has not been delivered: it records the refund decision and stops the order.",
    })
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

  const result = await executeRefund(
    {
      orderOps,
      runRefund: (input) => refundPaymentWorkflow(req.scope).run({ input }),
      describeError: (e) =>
        e instanceof MedusaError ? e.message : "The refund could not be completed.",
      availableBalance: () => paystackAvailableBalance(),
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
  if (!result.ok) {
    res.status(result.status).json({ message: result.message })
    return
  }

  // Refund-only has no second step, so the claim's job is done. Release it
  // so a further partial refund is not locked out (see header).
  await orderOps.releaseCancellation(result.claimId)

  // Tell the customer (SMS + email via the order-status subscribers). The
  // money has already moved, so a failed emit must never turn this into an
  // error response: an operator seeing "failed" would refund again.
  if (result.refunded !== null) {
    try {
      const eventBus = req.scope.resolve(Modules.EVENT_BUS)
      await eventBus.emit({
        name: REFUNDED_EVENT,
        data: { id: order.id, amount: result.refunded },
      })
    } catch (e) {
      req.scope
        .resolve(ContainerRegistrationKeys.LOGGER)
        ?.error?.(
          `[refund] refund notification not queued for order ${order.id}: ${
            e instanceof Error ? e.message : e
          }`
        )
    }
  }

  res.json({ ok: true, refunded: result.refunded })
}
