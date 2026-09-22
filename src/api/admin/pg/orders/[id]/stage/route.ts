import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { z } from "zod"
import { ORDER_OPS_MODULE } from "../../../../../../modules/order-ops"
import { ORDER_STAGES } from "../../../../../../modules/order-ops/models/order-assignment"
import type OrderOpsModuleService from "../../../../../../modules/order-ops/service"
import { resolveActorRole } from "../../../helpers"
import { roleAtLeast } from "../../../roles"
import { loadOrderFulfillmentMethod } from "../../../../../../utils/pickup-options"
import { syncMedusaToStage } from "./medusa-sync"
import { checkStageForMethod } from "./pickup-guard"

const bodySchema = z.object({
  stage: z.enum(ORDER_STAGES),
})

/**
 * Set the advisory fulfilment stage ("Move to In Progress" etc.). Any
 * stage→stage move is allowed — ops reality is messier than a strict state
 * machine (mis-clicks need undoing). The transition is recorded either way.
 *
 * Each move also drives Medusa's native order state (see medusa-sync.ts), so
 * fulfillment status, the storefront track page, and the customer email/SMS
 * subscribers all follow from this one endpoint. If Medusa refuses the
 * transition (e.g. cancelling a shipped order), the stage is left unchanged
 * and the operator gets the reason back as a 400.
 *
 * ⚠ `stage: "cancelled"` touches the MONEY PATH, not just a label. It is
 * therefore gated twice, and neither gate is redundant:
 *   - here, on ROLE: cancelling requires `admin` or above, matching the
 *     `orders/[id]/cancel` route. Every other stage stays open to any
 *     authenticated portal user (including `order-manager`).
 *   - in `medusa-sync.ts` via `cancel-guard.ts`, on MONEY: an order that still
 *     holds captured money cannot be cancelled from a one-click stage chip at
 *     all. It has to go through the Cancel Order dialog → `[id]/cancel`, which
 *     asks for a refund choice and a reason and records both.
 * Do not remove either as duplicated by the other — one bounds WHO, the other
 * bounds WHAT, and the guard also covers callers that never pass through here.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const parsed = bodySchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({
      message: `stage must be one of: ${ORDER_STAGES.join(", ")}`,
    })
    return
  }
  const { stage } = parsed.data

  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
  const { actor, role } = await resolveActorRole(req)

  // Real API-side permission, not tab-hiding — see the header comment.
  if (stage === "cancelled" && !roleAtLeast(role, "admin")) {
    res.status(403).json({
      message: "Cancelling an order requires an admin role.",
    })
    return
  }

  const assignment = await orderOps.ensureAssignment(req.params.id)
  if (assignment.stage === stage) {
    res.json({ assignment })
    return
  }

  // Pickup orders skip the courier leg; delivery orders are never "ready for
  // pickup" — see pickup-guard.ts. Checked before Medusa is touched, so a
  // refused move changes nothing and notifies no one.
  const method = await loadOrderFulfillmentMethod(
    req.scope.resolve(ContainerRegistrationKeys.QUERY),
    req.params.id
  )
  const check = checkStageForMethod(method, stage)
  if (!check.allowed) {
    res.status(409).json({ message: check.reason })
    return
  }

  // For "cancelled" the stage is written FIRST so the order.canceled
  // subscriber (which mirrors native cancellations into order-ops) sees it
  // already set and doesn't record a duplicate transition; every other stage
  // syncs Medusa first so a refused transition leaves the stage untouched.
  let updated: typeof assignment
  if (stage === "cancelled") {
    updated = await orderOps.updateOrderAssignments({
      id: assignment.id,
      stage,
    })
    try {
      await syncMedusaToStage(req.scope, req.params.id, stage, actor.id)
    } catch (e) {
      await orderOps.updateOrderAssignments({
        id: assignment.id,
        stage: assignment.stage,
      })
      respondSyncError(res, e)
      return
    }
  } else {
    try {
      await syncMedusaToStage(req.scope, req.params.id, stage, actor.id)
    } catch (e) {
      respondSyncError(res, e)
      return
    }
    updated = await orderOps.updateOrderAssignments({
      id: assignment.id,
      stage,
    })
  }

  await orderOps.createOrderActivities({
    order_id: req.params.id,
    type: "stage_changed",
    actor_id: actor.id,
    actor_name: actor.name,
    detail: `${assignment.stage} → ${stage}`,
  })

  res.json({ assignment: updated })
}

/** Expected workflow refusals → 400 with the reason; anything else → 500 via the global handler. */
function respondSyncError(res: MedusaResponse, e: unknown): void {
  if (e instanceof MedusaError) {
    res.status(400).json({ message: e.message })
    return
  }
  throw e
}
