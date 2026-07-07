import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ORDER_OPS_MODULE } from "../../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../../modules/order-ops/service"
import { resolveActor } from "../../../helpers"

/**
 * Claim an order for the logged-in admin user (the "Claim" action from the
 * CMS Admin designs). First-writer-wins: a 409 tells the UI someone else got
 * there first.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
  const actor = await resolveActor(req)

  const assignment = await orderOps.ensureAssignment(req.params.id)

  if (assignment.assigned_to_id && assignment.assigned_to_id !== actor.id) {
    res.status(409).json({
      message: `Order already claimed by ${assignment.assigned_to_name || "another user"}`,
    })
    return
  }

  if (assignment.assigned_to_id === actor.id) {
    res.json({ assignment })
    return
  }

  const updated = await orderOps.updateOrderAssignments({
    id: assignment.id,
    assigned_to_id: actor.id,
    assigned_to_name: actor.name,
    claimed_at: new Date(),
  })

  await orderOps.createOrderActivities({
    order_id: req.params.id,
    type: "claimed",
    actor_id: actor.id,
    actor_name: actor.name,
  })

  res.json({ assignment: updated })
}
