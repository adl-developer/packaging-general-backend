import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  Modules,
} from "@medusajs/framework/utils"

import { resolveYangoClient } from "../api/admin/pg/orders/[id]/delivery/yango-booking"
import { syncMedusaToStage } from "../api/admin/pg/orders/[id]/stage/medusa-sync"
import { ORDER_OPS_MODULE } from "../modules/order-ops"
import type OrderOpsModuleService from "../modules/order-ops/service"
import {
  TERMINAL_STATUSES,
  type ClaimStatus,
} from "../modules/yango-delivery/types"

/**
 * Scheduled status sync for Yango Delivery claims (quickstart step 4 —
 * Yango is pull-only, no webhooks).
 *
 * REWRITTEN 2026-08-19 for the booking flow: claims are booked through
 * `POST /admin/pg/orders/:id/delivery` and live on **order_assignment**
 * (yango_claim_id + yango_status), NOT on fulfillment.data — query.graph
 * cannot filter Medusa's JSONB `data`, and the assignment table gives the
 * "which orders have live claims" read an index. The old fulfillment-based
 * path (provider_id "yango_yango") never ran in production.
 *
 * On a status change the ORDER-OPS stage machinery does the heavy lifting —
 * `syncMedusaToStage` is idempotent and already fires the customer-facing
 * events, so courier reality drives the same path an operator's click does:
 *
 *   pickuped / delivery_arrived → stage in_transit  (shipment.created → "shipped" SMS/email)
 *   delivered / delivered_finish → stage delivered  (delivery.created → "delivered" SMS/email)
 *   cancelled* / failed / performer_not_found → recorded as a
 *   delivery_booking_cancelled activity; the ORDER stage is left for the
 *   operator — a failed courier is not a failed order.
 *
 * Concurrency: a Redis lock guards the cycle (two instances double-polling
 * is wasteful, not dangerous — every write here is idempotent).
 */
export default async function pollYangoStatuses(container: MedusaContainer) {
  // No token → the provider can never be enabled; skip all container work.
  if (!process.env.YANGO_OAUTH_TOKEN) return

  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  // Same resolution as the booking route — includes the token-only fallback
  // (the provider gates itself on env warehouse coords the Settings-based
  // config no longer sets).
  const client = resolveYangoClient(container)
  if (!client) {
    logger.info?.("[yango-poll] no Yango client (missing token) — skipping")
    return
  }

  const locking = tryResolveLocking(container)
  const lockKey = "yango-poll-status"
  if (locking) {
    try {
      await locking.acquire(lockKey, "yango-poll", 120)
    } catch {
      logger.info?.("[yango-poll] another worker is polling — skipping this tick")
      return
    }
  }

  try {
    const orderOps = container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
    const withClaims = await orderOps.listOrderAssignments(
      { yango_claim_id: { $ne: null } },
      { take: null }
    )
    const active = withClaims.filter(
      (a) =>
        a.yango_claim_id &&
        !TERMINAL_STATUSES.has((a.yango_status ?? "") as ClaimStatus) &&
        a.stage !== "delivered" &&
        a.stage !== "cancelled"
    )
    if (!active.length) {
      logger.info?.("[yango-poll] no active Yango claims — done")
      return
    }
    logger.info?.(`[yango-poll] checking ${active.length} active claim(s)`)

    for (const a of active) {
      const claimId = String(a.yango_claim_id)
      try {
        const claim = await client.getClaim(claimId)
        if (claim.status === a.yango_status) continue

        logger.info?.(
          `[yango-poll] order ${a.order_id}: ${a.yango_status ?? "—"} → ${claim.status}`
        )
        // The tracking page only exists once a courier is assigned —
        // tracking-links returns bare route points before that (seen live
        // 2026-09-03), so the booking stores null and we fill it in here on
        // the first status change that has one.
        let tracking = a.yango_tracking_url ?? null
        if (!tracking) {
          try {
            tracking = (await client.getTrackingLinks(claimId)).sharing_url ?? null
          } catch {
            /* still not available — try again next tick */
          }
        }
        await orderOps.updateOrderAssignments({
          id: a.id,
          yango_status: claim.status,
          ...(tracking ? { yango_tracking_url: tracking } : {}),
        })

        if (
          (claim.status === "pickuped" ||
            claim.status === "delivery_arrived" ||
            claim.status === "ready_for_delivery_confirmation") &&
          a.stage !== "in_transit"
        ) {
          await advanceStage(container, orderOps, a, "in_transit", claim.status)
        }

        if (
          claim.status === "delivered" ||
          claim.status === "delivered_finish"
        ) {
          await advanceStage(container, orderOps, a, "delivered", claim.status)
        }

        if (
          claim.status.startsWith("cancelled") ||
          claim.status === "failed" ||
          claim.status === "performer_not_found" ||
          claim.status === "estimating_failed"
        ) {
          await orderOps.createOrderActivities({
            order_id: a.order_id,
            type: "delivery_booking_cancelled",
            actor_id: null,
            actor_name: "Yango Delivery",
            detail: `Yango reported: ${claim.status.replace(/_/g, " ")} — the order stays with the operator.`,
          })
        }
      } catch (err) {
        logger.error?.(
          `[yango-poll] error polling claim ${claimId}: ${(err as Error).message}`
        )
      }
    }
  } finally {
    if (locking) {
      await locking.release(lockKey, "yango-poll").catch(() => undefined)
    }
  }
}

/** Stage move + Medusa sync + timeline row, attributed to Yango — the same
 *  three writes an operator's stage click produces, minus the HTTP layer. */
async function advanceStage(
  container: MedusaContainer,
  orderOps: OrderOpsModuleService,
  a: { id: string; order_id: string; stage: string },
  stage: "in_transit" | "delivered",
  yangoStatus: string
) {
  await syncMedusaToStage(container, a.order_id, stage, null)
  await orderOps.updateOrderAssignments({ id: a.id, stage })
  await orderOps.createOrderActivities({
    order_id: a.order_id,
    type: "stage_changed",
    actor_id: null,
    actor_name: "Yango Delivery",
    detail: `${a.stage} → ${stage}`,
  })
}

export const config = {
  name: "yango-poll-status",
  // Every 5 min — the scheduled-delivery product reads in days, so 5-minute
  // status granularity is ample.
  schedule: "*/5 * * * *",
}

type LockingShape = {
  acquire: (key: string, owner: string, ttl?: number) => Promise<unknown>
  release: (key: string, owner: string) => Promise<unknown>
}

function tryResolveLocking(container: MedusaContainer): LockingShape | null {
  try {
    return container.resolve(Modules.LOCKING) as unknown as LockingShape
  } catch {
    return null
  }
}
