import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { z } from "zod"
import { ORDER_OPS_MODULE } from "../../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../../modules/order-ops/service"
import { resolveActor } from "../../../helpers"

const bodySchema = z.object({
  note: z.string().trim().min(1).max(2000),
})

/** Append a free-text note to the order's activity timeline. */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const parsed = bodySchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ message: "note is required (max 2000 chars)" })
    return
  }

  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
  const actor = await resolveActor(req)

  // Make sure the assignment row exists so the order shows up in stage counts.
  await orderOps.ensureAssignment(req.params.id)

  const activity = await orderOps.createOrderActivities({
    order_id: req.params.id,
    type: "note",
    actor_id: actor.id,
    actor_name: actor.name,
    detail: parsed.data.note,
  })

  res.json({ activity })
}
