import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { z } from "zod"
import { ORDER_OPS_MODULE } from "../../../../../../modules/order-ops"
import { ORDER_STAGES } from "../../../../../../modules/order-ops/models/order-assignment"
import type OrderOpsModuleService from "../../../../../../modules/order-ops/service"
import { resolveActor } from "../../../helpers"

const bodySchema = z.object({
  stage: z.enum(ORDER_STAGES),
})

/**
 * Set the advisory fulfilment stage ("Move to In Progress" etc.). Any
 * stage→stage move is allowed — ops reality is messier than a strict state
 * machine (mis-clicks need undoing). The transition is recorded either way.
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
  const actor = await resolveActor(req)

  const assignment = await orderOps.ensureAssignment(req.params.id)
  if (assignment.stage === stage) {
    res.json({ assignment })
    return
  }

  const updated = await orderOps.updateOrderAssignments({
    id: assignment.id,
    stage,
  })

  await orderOps.createOrderActivities({
    order_id: req.params.id,
    type: "stage_changed",
    actor_id: actor.id,
    actor_name: actor.name,
    detail: `${assignment.stage} → ${stage}`,
  })

  res.json({ assignment: updated })
}
