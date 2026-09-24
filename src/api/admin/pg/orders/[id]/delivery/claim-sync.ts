import type { MedusaContainer } from "@medusajs/framework/types"
import type OrderOpsModuleService from "../../../../../../modules/order-ops/service"
import {
  summarizeClaim,
  type ClaimProgress,
} from "../../../../../../modules/yango-delivery/claim-progress"
import {
  ON_THE_WAY_STATUSES,
  carryCourierPhone,
  phoneFromForwarding,
  phoneNeedsRefresh,
} from "../../../../../../modules/yango-delivery/courier-details"
import type { YangoClient } from "../../../../../../modules/yango-delivery/client"
import type { Claim } from "../../../../../../modules/yango-delivery/types"
import { syncMedusaToStage } from "../stage/medusa-sync"

/**
 * Apply one fresh claims/info reading to an order assignment — the ONE
 * place courier reality is written back, shared by the 5-minute poller
 * (`jobs/yango-poll-status.ts`) and the dialog's Refresh status action.
 *
 * Writes, in order:
 *   1. `yango_status` + the `yango_progress` snapshot (courier, vehicle, ETA,
 *      stop visits) — the snapshot is written on EVERY call, not only on a
 *      status change, because ETA and stop visits move between statuses.
 *      From pickup on it also carries Yango's forwarded courier number for
 *      the customer (`courier-details.ts`).
 *   2. `yango_tracking_url`, filled in once Yango has a sharing page (it
 *      only exists after a courier is assigned — seen live 2026-09-03).
 *   3. The ORDER-OPS stage, forward only (`STAGE_RANK`): pickuped /
 *      delivery_arrived → in_transit (fires the "shipped" SMS/email via
 *      `syncMedusaToStage`), delivered → delivered. A courier update that was
 *      true earlier must never regress an operator's later stage.
 *   4. Courier failures (cancelled*, failed, performer_not_found) → a
 *      delivery_booking_cancelled activity; the order stage is left to the
 *      operator — a failed courier is not a failed order.
 */

type Assignment = {
  id: string
  order_id: string
  stage: string
  yango_status?: string | null
  yango_tracking_url?: string | null
  /** Previous snapshot — carries the courier phone between readings. */
  yango_progress?: unknown
}

export type ClaimSyncResult = {
  statusChanged: boolean
  status: string
  stageAdvancedTo: "in_transit" | "delivered" | null
}

export async function applyClaimUpdate(opts: {
  container: MedusaContainer
  orderOps: OrderOpsModuleService
  assignment: Assignment
  claim: Claim
  client: YangoClient
  now?: Date
}): Promise<ClaimSyncResult> {
  const { container, orderOps, assignment: a, claim, client } = opts
  const statusChanged = claim.status !== a.yango_status

  let tracking = a.yango_tracking_url ?? null
  if (!tracking) {
    try {
      tracking = (await client.getTrackingLinks(claim.id)).sharing_url ?? null
    } catch {
      /* still not available — next reading */
    }
  }

  const progress: ClaimProgress = summarizeClaim(claim, opts.now)
  Object.assign(
    progress,
    carryCourierPhone(a.yango_progress as ClaimProgress | null, progress.courier_name)
  )
  // The customer's courier number, once the courier HAS the order. Saved
  // here, BEFORE the stage move below fires the "on its way" SMS/email, so
  // both can print it; renewed near expiry so the tracking page stays
  // callable. A failed lookup only means the messages go without a number.
  if (ON_THE_WAY_STATUSES.has(claim.status) && phoneNeedsRefresh(progress, opts.now)) {
    const dest = (claim.route_points ?? []).find((p) => p.type === "destination")
    try {
      const fresh = phoneFromForwarding(
        await client.getCourierPhone(claim.id, dest?.id),
        opts.now
      )
      if (fresh) Object.assign(progress, fresh)
    } catch {
      /* no number this reading — next one retries */
    }
  }

  await orderOps.updateOrderAssignments({
    id: a.id,
    yango_status: claim.status,
    yango_progress: progress,
    ...(tracking ? { yango_tracking_url: tracking } : {}),
  })

  let stageAdvancedTo: ClaimSyncResult["stageAdvancedTo"] = null
  if (
    (claim.status === "pickuped" ||
      claim.status === "delivery_arrived" ||
      claim.status === "ready_for_delivery_confirmation") &&
    a.stage !== "in_transit"
  ) {
    if (await advanceStage(container, orderOps, a, "in_transit", claim.status)) {
      stageAdvancedTo = "in_transit"
    }
  }
  if (claim.status === "delivered" || claim.status === "delivered_finish") {
    if (await advanceStage(container, orderOps, a, "delivered", claim.status)) {
      stageAdvancedTo = "delivered"
    }
  }

  if (
    statusChanged &&
    (claim.status.startsWith("cancelled") ||
      claim.status === "failed" ||
      claim.status === "performer_not_found" ||
      claim.status === "estimating_failed")
  ) {
    await orderOps.createOrderActivities({
      order_id: a.order_id,
      type: "delivery_booking_cancelled",
      actor_id: null,
      actor_name: "Yango Delivery",
      detail: `Yango reported: ${claim.status.replace(/_/g, " ")}. The order stays with the operator.`,
    })
  }

  return { statusChanged, status: claim.status, stageAdvancedTo }
}

/** Stage order — a courier update must never move an order BACKWARDS. */
export const STAGE_RANK: Record<string, number> = {
  new: 0,
  in_progress: 1,
  ready_for_delivery: 2,
  // Pickup orders never carry a Yango claim; ranked beside its delivery twin.
  ready_for_pickup: 2,
  scheduled: 3,
  in_transit: 4,
  delivered: 5,
  cancelled: 9,
}

/** Stage move + Medusa sync + timeline row, attributed to Yango — the same
 *  three writes an operator's stage click produces, minus the HTTP layer.
 *  Re-reads the assignment RIGHT before writing: the caller's snapshot may
 *  be a cycle old (review 2026-09-04). Returns true when it moved. */
async function advanceStage(
  container: MedusaContainer,
  orderOps: OrderOpsModuleService,
  a: { id: string; order_id: string; stage: string },
  stage: "in_transit" | "delivered",
  yangoStatus: string
): Promise<boolean> {
  const [current] = await orderOps.listOrderAssignments({ id: a.id })
  const from = current?.stage ?? a.stage
  if ((STAGE_RANK[from] ?? 0) >= (STAGE_RANK[stage] ?? 0)) return false
  await syncMedusaToStage(container, a.order_id, stage, null)
  await orderOps.updateOrderAssignments({ id: a.id, stage })
  await orderOps.createOrderActivities({
    order_id: a.order_id,
    type: "stage_changed",
    actor_id: null,
    actor_name: "Yango Delivery",
    detail: `${from} → ${stage} (courier: ${yangoStatus.replace(/_/g, " ")})`,
  })
  return true
}
