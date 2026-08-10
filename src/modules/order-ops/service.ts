import { MedusaService } from "@medusajs/framework/utils"
import OrderAssignment from "./models/order-assignment"
import OrderActivity from "./models/order-activity"
import OrderCancellation, {
  type CancellationOutcome,
} from "./models/order-cancellation"

/** Postgres unique-violation. MikroORM surfaces the driver code unchanged. */
const UNIQUE_VIOLATION = "23505"

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null
  return e?.code === UNIQUE_VIOLATION || e?.cause?.code === UNIQUE_VIOLATION
}

class OrderOpsModuleService extends MedusaService({
  OrderAssignment,
  OrderActivity,
  OrderCancellation,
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

  /**
   * Claim the exclusive right to cancel/refund an order.
   *
   * ⚠ THE INSERT IS THE LOCK — see `models/order-cancellation.ts`. Do not
   * "optimise" this into a `list` + `create`: a read-then-write leaves the
   * exact concurrent window this closes, and what fits through that window is
   * a second Paystack refund.
   *
   * Returns `null` when another attempt already holds the order, which the
   * route turns into a 409. Never throws for that case.
   */
  async claimCancellation(input: {
    order_id: string
    mode: string
    amount: number | null
    actor_id: string | null
    actor_name: string | null
    reference: string | null
  }) {
    try {
      return await this.createOrderCancellations({
        ...input,
        outcome: "in_progress" as CancellationOutcome,
      })
    } catch (err) {
      if (isUniqueViolation(err)) {
        return null
      }
      throw err
    }
  }

  /** Stamp the terminal state onto a held claim. */
  async settleCancellation(id: string, outcome: CancellationOutcome) {
    return await this.updateOrderCancellations({ id, outcome })
  }

  /**
   * Release a claim so the operator can try again. ONLY safe for failures
   * that moved no money and cancelled nothing — anything else must keep its
   * row so the retry is refused and a human looks at it.
   */
  async releaseCancellation(id: string) {
    await this.deleteOrderCancellations(id)
  }
}

export default OrderOpsModuleService
