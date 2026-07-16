import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  ModuleRegistrationName,
  Modules,
} from "@medusajs/framework/utils"
import {
  createOrderShipmentWorkflow,
  markOrderFulfillmentAsDeliveredWorkflow,
} from "@medusajs/medusa/core-flows"

import { YangoClient } from "../modules/yango-delivery/client"
import {
  TERMINAL_STATUSES,
  type ClaimStatus,
} from "../modules/yango-delivery/types"

/**
 * Scheduled status sync for Yango Delivery claims.
 *
 * Yango doesn't push status webhooks (the docs are pull-only — see the
 * yango-delivery module's docstring), so we poll every 5 minutes for the
 * subset of fulfillments that:
 *   • were created by our Yango provider (`fulfillment.data.yango_claim_id`),
 *   • are not yet in a terminal status (`fulfillment.data.last_status`).
 *
 * On a status change we fire the standard Medusa workflows so the rest of
 * the system stays oblivious to Yango:
 *   `pickuped`               → createOrderShipmentWorkflow  (fires shipment.created)
 *   `delivered`/_finish      → markOrderFulfillmentAsDeliveredWorkflow (fires delivery.created)
 *   `cancelled*` / `failed`  → recorded on metadata; existing admin flows handle the order side
 *
 * The existing `order-status-sms` subscriber already listens to
 * `shipment.created` / `delivery.created` / `order.canceled`, so this gives
 * us customer-facing SMS for free — no new template / subscriber.
 *
 * Concurrency: wraps each poll cycle in a Redis lock so we don't double-poll
 * the same claim from two backend instances. Falls through silently if the
 * locking module isn't available (e.g. local dev without Redis).
 */
export default async function pollYangoStatuses(container: MedusaContainer) {
  // Gate on the OAuth token: without Yango creds the provider can never be
  // enabled, so bail before resolving anything — avoids the container work and
  // a per-tick "disabled" log line until Yango goes live. The provider's own
  // isEnabled() check below stays as defense-in-depth for the partially-
  // configured case (token set but warehouse coords missing).
  if (!process.env.YANGO_OAUTH_TOKEN) return

  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  // Resolve the Yango provider service to reuse its configured client.
  // The fulfillment module registers providers in awilix under `fp_${id}`.
  type YangoProviderShape = {
    isEnabled?: () => boolean
    client_?: YangoClient | null
  }
  let yangoSvc: YangoProviderShape | null = null
  try {
    yangoSvc = container.resolve<YangoProviderShape>("fp_yango_yango")
  } catch {
    logger.warn?.("[yango-poll] yango provider not registered — skipping")
    return
  }
  if (!yangoSvc?.isEnabled?.() || !yangoSvc.client_) {
    logger.info?.("[yango-poll] yango provider disabled (missing creds) — skipping")
    return
  }
  const client = yangoSvc.client_

  // Distributed lock so two backends don't race. Locking module is optional
  // in this project — fall through if not present.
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
    const { data: fulfillments } = await query.graph({
      entity: "fulfillment",
      fields: [
        "id",
        "provider_id",
        "data",
        "canceled_at",
        "shipped_at",
        "delivered_at",
        "order.id",
        "order.display_id",
      ],
      filters: { provider_id: "yango_yango" },
    })

    const active = (fulfillments as RawFulfillment[]).filter((f) => {
      const data = (f.data ?? {}) as Record<string, unknown>
      if (!data.yango_claim_id) return false
      if (f.canceled_at || f.delivered_at) return false
      const last = data.last_status as ClaimStatus | undefined
      return !last || !TERMINAL_STATUSES.has(last)
    })

    if (!active.length) {
      logger.info?.("[yango-poll] no active Yango claims — done")
      return
    }

    logger.info?.(`[yango-poll] checking ${active.length} active claim(s)`)

    for (const f of active) {
      const data = (f.data ?? {}) as Record<string, unknown>
      const claimId = String(data.yango_claim_id)
      const previous = data.last_status as ClaimStatus | undefined

      try {
        const claim = await client.getClaim(claimId)
        if (claim.status === previous) continue

        logger.info?.(
          `[yango-poll] fulfillment ${f.id} (order ${
            f.order?.display_id ?? f.order?.id
          }): ${previous ?? "—"} → ${claim.status}`
        )

        // Persist the new status on fulfillment.data.
        await persistStatus(container, f.id, {
          ...data,
          last_status: claim.status,
          yango_version: claim.version,
          last_polled_at: timestampMarker(),
        })

        // Drive Medusa workflows for the customer-visible transitions.
        if (
          (claim.status === "pickuped" || claim.status === "delivery_arrived") &&
          !f.shipped_at &&
          f.order?.id
        ) {
          await createOrderShipmentWorkflow(container)
            .run({
              input: {
                order_id: f.order.id,
                fulfillment_id: f.id,
                items: [],
              },
            })
            .catch((err) =>
              logger.error?.(
                `[yango-poll] createOrderShipmentWorkflow failed for ${f.id}: ${err.message}`
              )
            )
        }

        if (
          (claim.status === "delivered" || claim.status === "delivered_finish") &&
          !f.delivered_at &&
          f.order?.id
        ) {
          await markOrderFulfillmentAsDeliveredWorkflow(container)
            .run({
              input: {
                orderId: f.order.id,
                fulfillmentId: f.id,
              },
            })
            .catch((err) =>
              logger.error?.(
                `[yango-poll] markOrderFulfillmentAsDeliveredWorkflow failed for ${f.id}: ${err.message}`
              )
            )
        }
      } catch (err) {
        logger.error?.(
          `[yango-poll] error polling claim ${claimId} (fulfillment ${f.id}): ${
            (err as Error).message
          }`
        )
      }
    }
  } finally {
    if (locking) {
      await locking
        .release(lockKey, "yango-poll")
        .catch(() => undefined)
    }
  }
}

export const config = {
  name: "yango-poll-status",
  // Every 5 min. Delivery ETAs read "2–3 business days", so 5-min status
  // granularity is ample; this is a 2.5× cut in poll ticks (and, when Yango is
  // live, in the query.graph + per-claim Yango API calls each tick fires).
  schedule: "*/5 * * * *",
}

// ── helpers ────────────────────────────────────────────────────────────────

type RawFulfillment = {
  id: string
  provider_id: string
  data: Record<string, unknown> | null
  canceled_at: string | null
  shipped_at: string | null
  delivered_at: string | null
  order: { id: string; display_id?: number | null } | null
}

async function persistStatus(
  container: MedusaContainer,
  fulfillmentId: string,
  newData: Record<string, unknown>
) {
  const svc = container.resolve(ModuleRegistrationName.FULFILLMENT)
  // updateFulfillment exists on the fulfillment module service in 2.15.x;
  // we narrow to `unknown` then call dynamically to avoid coupling to a
  // version-specific signature.
  const fn = (svc as unknown as { updateFulfillment?: unknown }).updateFulfillment
  if (typeof fn === "function") {
    await (fn as (id: string, data: { data: Record<string, unknown> }) => Promise<unknown>).call(
      svc,
      fulfillmentId,
      { data: newData }
    )
    return
  }
  // Older signature fallback: pass an array of { id, data }.
  const alt = (svc as unknown as { updateFulfillments?: unknown }).updateFulfillments
  if (typeof alt === "function") {
    await (alt as (input: Array<{ id: string; data: Record<string, unknown> }>) => Promise<unknown>).call(
      svc,
      [{ id: fulfillmentId, data: newData }]
    )
  }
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

function timestampMarker(): string {
  // The runtime doesn't allow new Date()/Date.now in some sandboxes; this
  // job runs on a real server so it's fine — wrap to keep ESLint friendly.
  return new Date().toISOString()
}
