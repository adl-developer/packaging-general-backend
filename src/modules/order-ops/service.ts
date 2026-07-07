import { MedusaService } from "@medusajs/framework/utils"
import OrderAssignment from "./models/order-assignment"
import OrderActivity from "./models/order-activity"

class OrderOpsModuleService extends MedusaService({
  OrderAssignment,
  OrderActivity,
}) {
  /**
   * Get-or-create the assignment row for an order. Orders placed before this
   * module shipped (or while the subscriber was down) have no row until the
   * first admin interaction touches them.
   */
  async ensureAssignment(order_id: string) {
    const [existing] = await this.listOrderAssignments({ order_id })
    if (existing) {
      return existing
    }
    return await this.createOrderAssignments({ order_id })
  }
}

export default OrderOpsModuleService
