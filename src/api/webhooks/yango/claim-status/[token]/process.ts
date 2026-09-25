import type { MedusaContainer } from "@medusajs/framework/types"
import { ORDER_OPS_MODULE } from "../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../modules/order-ops/service"
import { applyClaimUpdate } from "../../../../admin/pg/orders/[id]/delivery/claim-sync"
import {
  resolveYangoClient,
  withBookingLock,
} from "../../../../admin/pg/orders/[id]/delivery/yango-booking"

export type CallbackOutcome = "unknown_claim" | "no_client" | "updated" | "unchanged"

type Deps = {
  resolveClient: typeof resolveYangoClient
  apply: typeof applyClaimUpdate
  lock: typeof withBookingLock
}

const DEFAULT_DEPS: Deps = {
  resolveClient: resolveYangoClient,
  apply: applyClaimUpdate,
  lock: withBookingLock,
}

/**
 * One Yango status ping → the same write-back the poller and the Refresh
 * status button do (`applyClaimUpdate`: status, courier snapshot + phone,
 * In Transit / Delivered with the customer SMS/email).
 *
 * Runs under the order's booking lock so it can't interleave with a Book,
 * a Cancel, or a second ping for the same claim, and it re-reads the
 * assignment INSIDE the lock. Claims we never booked (made in Yango's own
 * dashboard) are ignored.
 */
export async function processYangoCallback(
  container: MedusaContainer,
  claimId: string,
  deps: Deps = DEFAULT_DEPS
): Promise<CallbackOutcome> {
  const orderOps = container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
  const [found] = await orderOps.listOrderAssignments({ yango_claim_id: claimId }, { take: 1 })
  if (!found) return "unknown_claim"
  const client = deps.resolveClient(container)
  if (!client) return "no_client"

  return deps.lock(container, found.order_id, async () => {
    const [fresh] = await orderOps.listOrderAssignments({ id: found.id }, { take: 1 })
    // Re-booked while we waited: the ping is about an old claim.
    if (!fresh || fresh.yango_claim_id !== claimId) return "unknown_claim"
    const claim = await client.getClaim(claimId)
    const result = await deps.apply({
      container,
      orderOps,
      assignment: fresh as Parameters<typeof applyClaimUpdate>[0]["assignment"],
      claim,
      client,
    })
    return result.statusChanged ? "updated" : "unchanged"
  })
}
