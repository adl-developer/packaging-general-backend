import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ORDER_OPS_MODULE } from "../../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../../modules/order-ops/service"

/** Assignment + activity timeline for one order (order id, not display id). */
export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)

  const assignment = await orderOps.ensureAssignment(req.params.id)
  const activities = await orderOps.listOrderActivities(
    { order_id: req.params.id },
    { order: { created_at: "DESC" }, take: 100 }
  )

  res.json({ assignment, activities })
}
