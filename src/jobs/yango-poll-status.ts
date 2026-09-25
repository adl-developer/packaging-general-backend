import type { ILockingModule, MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  Modules,
} from "@medusajs/framework/utils"

import { applyClaimUpdate } from "../api/admin/pg/orders/[id]/delivery/claim-sync"
import { resolveYangoClient, withBookingLock } from "../api/admin/pg/orders/[id]/delivery/yango-booking"
import { ORDER_OPS_MODULE } from "../modules/order-ops"
import type OrderOpsModuleService from "../modules/order-ops/service"
import { TERMINAL_STATUSES } from "../modules/yango-delivery/types"

/**
 * Scheduled status sync for Yango Delivery claims (quickstart step 4).
 * Since 2026-09-25 each booking also registers a status webhook
 * (`api/webhooks/yango/claim-status`) that applies changes within seconds;
 * this poll stays as the backstop because Yango doesn't guarantee delivery.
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
  // ⚠ Medusa's ILockingModule takes an OPTIONS object: { ownerId, expire }.
  // The previous positional call `acquire(key, "yango-poll", 120)` was typed
  // away by a hand-written shape and set the Redis lock with NO expiry — one
  // crash mid-cycle (a Render redeploy is enough) and every later tick
  // skipped forever, silently killing status sync (review 2026-09-04).
  // 240 s > the worst realistic cycle (a handful of 15 s-timeout claims with
  // one retry each), so a live cycle never loses its lock to a second
  // instance, and a dead one frees itself within four minutes.
  const LOCK_OWNER = "yango-poll"
  const LOCK_EXPIRE_S = 240
  if (locking) {
    try {
      await locking.acquire(lockKey, { ownerId: LOCK_OWNER, expire: LOCK_EXPIRE_S })
    } catch {
      // warn, not info: a lock held for many ticks is exactly the failure
      // this comment describes, and it must be visible in the logs.
      logger.warn?.(
        `[yango-poll] lock "${lockKey}" held elsewhere — skipping this tick (expires within ${LOCK_EXPIRE_S}s if its holder died)`
      )
      return
    }
  }

  try {
    const orderOps = container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
    // Filter in the DATABASE: the previous version loaded every claim ever
    // created and filtered in JS, growing with the store's whole history
    // every five minutes.
    const active = await orderOps.listOrderAssignments(
      {
        yango_claim_id: { $ne: null },
        yango_status: { $nin: [...TERMINAL_STATUSES] },
        stage: { $nin: ["delivered", "cancelled"] },
      },
      { take: null }
    )
    if (!active.length) {
      logger.info?.("[yango-poll] no active Yango claims — done")
      return
    }
    logger.info?.(`[yango-poll] checking ${active.length} active claim(s)`)

    for (const a of active) {
      const claimId = String(a.yango_claim_id)
      try {
        // Under the order's booking lock, from a FRESH read: the Yango
        // status webhook (2026-09-25) writes the same record and may have
        // just done so; a cycle-old snapshot must not overwrite it.
        const result = await withBookingLock(container, a.order_id, async () => {
          const [fresh] = await orderOps.listOrderAssignments({ id: a.id }, { take: 1 })
          if (!fresh || fresh.yango_claim_id !== a.yango_claim_id) return null
          const claim = await client.getClaim(claimId)
          // Written on EVERY tick, not only on a status change: the courier's
          // ETA and stop visits move within a status, and the banner shows
          // them. All the writing lives in applyClaimUpdate, shared with the
          // dialog's Refresh status action and the webhook.
          return applyClaimUpdate({
            container,
            orderOps,
            assignment: fresh as Parameters<typeof applyClaimUpdate>[0]["assignment"],
            claim,
            client,
          })
        })
        if (result?.statusChanged) {
          logger.info?.(
            `[yango-poll] order ${a.order_id}: ${a.yango_status ?? "—"} → ${result.status}${
              result.stageAdvancedTo ? ` (stage → ${result.stageAdvancedTo})` : ""
            }`
          )
        }
      } catch (err) {
        logger.error?.(
          `[yango-poll] error polling claim ${claimId}: ${(err as Error).message}`
        )
      }
    }
  } finally {
    if (locking) {
      await locking
        .release(lockKey, { ownerId: LOCK_OWNER })
        .catch(() => undefined)
    }
  }
}

export const config = {
  name: "yango-poll-status",
  // Every 5 min — the scheduled-delivery product reads in days, so 5-minute
  // status granularity is ample.
  schedule: "*/5 * * * *",
}

// Typed against Medusa's real interface — the previous hand-written shape is
// what let the positional (no-TTL) call compile.
function tryResolveLocking(container: MedusaContainer): ILockingModule | null {
  try {
    return container.resolve<ILockingModule>(Modules.LOCKING)
  } catch {
    return null
  }
}
