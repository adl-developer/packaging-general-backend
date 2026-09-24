import type { MedusaContainer } from "@medusajs/framework/types"
import { ORDER_OPS_MODULE } from "../modules/order-ops"
import type OrderOpsModuleService from "../modules/order-ops/service"
import type { ClaimProgress } from "../modules/yango-delivery/claim-progress"
import {
  customerCourier,
  type CustomerCourier,
} from "../modules/yango-delivery/courier-details"

/**
 * The courier to name in an order's "on its way" SMS/email: read off the
 * order's Yango booking (`order_assignment`), shown only once Yango reports
 * the courier has picked up (see `courier-details.ts`).
 *
 * Never throws: any failure means the message goes out as it always did,
 * without the courier lines. A notification is not worth losing over this.
 */
export async function loadCustomerCourier(
  container: Pick<MedusaContainer, "resolve">,
  orderId: string
): Promise<CustomerCourier | null> {
  try {
    const orderOps = container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
    const [a] = await orderOps.listOrderAssignments({ order_id: orderId }, { take: 1 })
    if (!a?.yango_claim_id) return null
    return customerCourier(
      a.yango_status as string | null,
      (a.yango_progress as ClaimProgress | null) ?? null
    )
  } catch {
    return null
  }
}
