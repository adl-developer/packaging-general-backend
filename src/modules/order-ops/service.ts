import { MedusaService } from "@medusajs/framework/utils"
import OrderAssignment from "./models/order-assignment"
import OrderActivity from "./models/order-activity"
import OrderCancellation, {
  type CancellationOutcome,
} from "./models/order-cancellation"
import CustomerReference from "./models/customer-reference"
import {
  customerCodeLetters,
  generateCustomerCode,
  type CustomerCodeInput,
} from "../../utils/customer-code"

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
  CustomerReference,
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

  /**
   * Customer IDs ("C-TLRA-1Y8H") already assigned, keyed by lower-cased
   * email. Read-only: emails without one are simply absent.
   */
  async customerCodesByEmail(emails: string[]): Promise<Map<string, string>> {
    const keys = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))]
    const out = new Map<string, string>()
    if (!keys.length) return out
    const rows = await this.listCustomerReferences(
      { email: keys },
      { select: ["email", "code"], take: keys.length }
    )
    for (const row of rows) out.set(row.email, row.code)
    return out
  }

  /**
   * The customer's ID, assigning one on first sight (2026-10-06). The letters
   * come from `input` ONLY when the email has no ID yet; an existing ID is
   * returned untouched even if the name or company has since changed.
   *
   * Two requests can meet the same new email at once (the customers list and
   * an order page, say). The email's unique index makes the slower insert
   * fail; it then reads back the winner's ID. A clash on the random suffix
   * fails the same way and simply tries another suffix.
   */
  async ensureCustomerCode(input: CustomerCodeInput & { email: string }): Promise<string | null> {
    const email = input.email.trim().toLowerCase()
    if (!email) return null
    const existing = await this.customerCodesByEmail([email])
    if (existing.has(email)) return existing.get(email)!
    const letters = customerCodeLetters(input)
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const row = await this.createCustomerReferences({
          email,
          code: generateCustomerCode(letters),
        })
        return row.code
      } catch (err) {
        if (!isUniqueViolation(err)) throw err
        const winner = await this.customerCodesByEmail([email])
        if (winner.has(email)) return winner.get(email)!
      }
    }
    throw new Error(`Could not assign a Customer ID for ${email} after 8 attempts`)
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
