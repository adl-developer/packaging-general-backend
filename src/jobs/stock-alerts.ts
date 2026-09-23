import type { MedusaContainer } from "@medusajs/framework/types"
import type { IInventoryService } from "@medusajs/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import { EMAIL_MODULE } from "../modules/email"
import type EmailModuleService from "../modules/email/service"
import { readThreshold } from "../api/admin/pg/inventory/aggregate"
import { diffAlerts, type AlertRow } from "../utils/stock-alert-diff"

/**
 * Hourly low-stock check.
 *
 * A JOB rather than an event subscriber on purpose: stock moves through several
 * paths — order placement, fulfilment, our add-stock route, and anyone editing
 * in Medusa's own admin UI. A periodic recompute catches all of them; a
 * subscriber would silently miss whichever path nobody remembered to hook.
 *
 * Recipients are every Medusa admin user. Roles are not real data yet (the
 * admin portal's TeamRole is a mock-only type and Medusa v2 has no built-in
 * RBAC), so filtering by role comes later.
 *
 * Inventory is a hard block at checkout (zero available stops a customer
 * from buying), but that enforcement lives entirely in the storefront cart/
 * checkout path and Medusa's own inventory module — this job reads and
 * notifies, it never blocks or alters a sale itself.
 */
export default async function checkStockAlerts(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  // Resolve + gate on email FIRST, before any query.graph work: scanning and
  // stamping while nothing is delivered would mark alerts as "sent" that no
  // one received, and the email module's disabled-by-default contract means
  // this is the common case until SMTP creds exist on Render.
  let email: EmailModuleService | null = null
  try {
    email = container.resolve<EmailModuleService>(EMAIL_MODULE)
  } catch {
    logger.info?.("[stock-alerts] email module not registered — skipping")
    return
  }
  if (!email.isEnabled()) {
    logger.info?.("[stock-alerts] email disabled (no SMTP creds) — skipping")
    return
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const inventory = container.resolve(Modules.INVENTORY)

  const { data: products } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "title",
      "variants.id",
      "variants.title",
      "variants.sku",
      "variants.inventory.id",
      "variants.inventory.metadata",
      "variants.inventory.location_levels.stocked_quantity",
      "variants.inventory.reservation_items.quantity",
    ],
    filters: { status: "published" },
  })

  const rows: AlertRow[] = []
  for (const product of products as RawProduct[]) {
    for (const variant of product.variants ?? []) {
      const row = buildAlertRow(product.title ?? "-", variant)
      if (row) rows.push(row)
    }
  }

  const { crossed, recovered } = diffAlerts(rows)
  if (!crossed.length && !recovered.length) {
    logger.info?.(`[stock-alerts] ${rows.length} threshold(s) checked — no changes`)
    return
  }

  // Only attempt a send (and only resolve recipients) when there is
  // something newly crossed to report — recovered-only runs never touch
  // email at all.
  let recipients: string[] = []
  let sendResult: { sent: boolean; error?: string } | null = null
  if (crossed.length) {
    recipients = await adminEmails(query)
    if (!recipients.length) {
      // No one to tell means the alert would be lost silently if we stamped
      // it anyway — leave it unstamped so the next run tries again.
      logger.warn?.("[stock-alerts] no admin users to notify — not stamping")
    } else {
      sendResult = await email.sendStockAlert({ to: recipients, rows: crossed })
      if (!sendResult.sent) {
        // Do NOT stamp on a failed send, or the alert is lost forever — the
        // next hourly run is the retry.
        logger.error?.(`[stock-alerts] send failed (${sendResult.error}) — will retry next run`)
      } else {
        logger.info?.(
          `[stock-alerts] alerted ${crossed.length} item(s) to ${recipients.length} admin(s)`
        )
      }
    }
  }

  // The "never stamp unless the email actually went out" decision is a pure
  // function (see planStampWrites below) precisely so it can't be silently
  // broken by a future reorder of the branches above without a test noticing.
  const plan = planStampWrites({
    crossed,
    recovered,
    recipientCount: recipients.length,
    sendResult,
  })

  if (plan.toStamp.length) {
    await stampAlerts(inventory, plan.toStamp, new Date().toISOString())
  }
  if (plan.toClear.length) {
    await stampAlerts(inventory, plan.toClear, null)
    logger.info?.(`[stock-alerts] cleared ${plan.toClear.length} recovered item(s)`)
  }
}

export const config = {
  name: "stock-alerts",
  // Hourly. Stock is restocked in batches, not continuously — a tighter
  // cadence would add container work without telling anyone anything sooner.
  schedule: "0 * * * *",
}

// ── pure helpers ─────────────────────────────────────────────────────────
// Kept dependency-free (no container, no query.graph) so the metadata → row
// normalisation is unit-testable on its own, the same way stock-alert-diff.ts
// and aggregate.ts are.

export type RawInventoryItem = {
  id: string
  metadata?: Record<string, unknown> | null
  location_levels?: { stocked_quantity?: number | null }[] | null
  reservation_items?: { quantity?: number | null }[] | null
}

export type RawVariant = {
  id: string
  title?: string | null
  sku?: string | null
  /** Medusa link fieldAlias `variants.inventory` — a LIST, even for one item. */
  inventory?: RawInventoryItem[] | null
}

export type RawProduct = {
  id: string
  title?: string | null
  variants?: RawVariant[] | null
}

/**
 * `low_stock_alerted_at` is cleared by writing `""` — Medusa's metadata-merge
 * sentinel for "remove this key" (see stampAlerts below, and setThreshold's
 * JSDoc in ../api/admin/pg/inventory/resolve.ts, which clears the same key the
 * same way). A blank or whitespace-only string must therefore read as "no
 * stamp outstanding", exactly as readThreshold treats a blank
 * low_stock_threshold as unset.
 *
 * This is written out explicitly — rather than left to diffAlerts' `!alertedAt`
 * truthiness check happening to treat `""` as falsy — so the behaviour is
 * documented intent, not an accident of what JavaScript considers falsy.
 */
export function normalizeAlertedAt(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  return raw.trim() === "" ? null : raw
}

export type StampPlan = {
  /** inventoryItemIds to write a fresh `low_stock_alerted_at` stamp onto. */
  toStamp: string[]
  /** inventoryItemIds to clear `low_stock_alerted_at` from (recovered). */
  toClear: string[]
}

/**
 * Pure decision: given what `diffAlerts` found and how the notification
 * attempt went, which inventory items should actually be stamped or cleared?
 *
 * "Never stamp unless the email actually went out" is the entire reason this
 * job exists — a stamp written after a failed send, or with no recipients,
 * loses that alert permanently, because `diffAlerts` will then see an
 * `alertedAt` and never re-report it. Isolating the decision here means a
 * future edit that reorders the if/else branches in `checkStockAlerts`
 * around it gets caught by a plain assertion on this function, with no
 * container, email service, or inventory fake required.
 */
export function planStampWrites(params: {
  crossed: AlertRow[]
  recovered: AlertRow[]
  /** How many admin addresses `adminEmails` resolved (0 if none, or if no
   *  crossed rows meant it was never queried). */
  recipientCount: number
  /** null when no send was attempted (no crossed rows, or no recipients). */
  sendResult: { sent: boolean } | null
}): StampPlan {
  const { crossed, recovered, recipientCount, sendResult } = params
  const delivered =
    crossed.length > 0 && recipientCount > 0 && sendResult?.sent === true
  return {
    toStamp: delivered ? crossed.map((r) => r.inventoryItemId) : [],
    // Recovery never depends on the send outcome — a recovered row by
    // definition already has a stamp to clear regardless of whether this
    // run had anything newly crossed to email about.
    toClear: recovered.map((r) => r.inventoryItemId),
  }
}

/**
 * One product+variant → an AlertRow, or null if the variant is out of scope
 * for alerting: no inventory item (not stock-managed), or no threshold set
 * (an operator who never asked to be told about this variant must never be
 * told — readThreshold is the single source of truth for "unset").
 */
export function buildAlertRow(productTitle: string, variant: RawVariant): AlertRow | null {
  const item = variant.inventory?.[0]
  if (!item) return null

  const threshold = readThreshold(item.metadata)
  if (threshold === null) return null

  const stocked = (item.location_levels ?? []).reduce(
    (sum, l) => sum + Number(l.stocked_quantity ?? 0),
    0
  )
  // Total reservations — order commitments AND staff holds both make stock
  // unavailable, so both count against the alert (unlike the Reserved column
  // on the admin screen, which deliberately shows staff holds only).
  const reserved = (item.reservation_items ?? []).reduce(
    (sum, r) => sum + Number(r.quantity ?? 0),
    0
  )

  return {
    inventoryItemId: item.id,
    productTitle,
    variantTitle: variant.title ?? "-",
    sku: variant.sku ?? null,
    available: Math.max(0, stocked - reserved),
    threshold,
    alertedAt: normalizeAlertedAt(item.metadata?.low_stock_alerted_at),
  }
}

// ── I/O helpers ──────────────────────────────────────────────────────────

type GraphQuery = { graph: (cfg: Record<string, unknown>) => Promise<{ data: unknown[] }> }

async function adminEmails(query: GraphQuery): Promise<string[]> {
  const { data: users } = await query.graph({
    entity: "user",
    fields: ["id", "email", "deleted_at"],
  })
  return (users as { email?: string | null; deleted_at?: string | null }[])
    .filter((u) => u.email && !u.deleted_at)
    .map((u) => u.email as string)
}

/**
 * Set or clear `low_stock_alerted_at`, preserving the threshold beside it.
 *
 * ⚠ Clearing MUST assign the empty string, never `delete` the key. Medusa's
 * generated update path runs
 * `entity_.metadata = mergeMetadata(entity_.metadata ?? {}, update_.metadata)`
 * whenever `isPresent(update_.metadata)`, and `mergeMetadata` (see
 * @medusajs/utils/dist/common/merge-metadata.js) treats a key ABSENT from the
 * update object as "keep the existing value" — only a key set to the literal
 * `""` is removed. A `delete`d key on our local copy is simply absent from
 * what we send, so Medusa reads that as untouched and silently restores the
 * old value from the database. `""` is the only real "remove this key"
 * signal — see setThreshold in ../api/admin/pg/inventory/resolve.ts, which
 * clears its own metadata key the same way.
 */
async function stampAlerts(
  inventory: IInventoryService,
  inventoryItemIds: string[],
  stamp: string | null
): Promise<void> {
  for (const id of inventoryItemIds) {
    const item = await inventory.retrieveInventoryItem(id)
    const metadata = { ...(item.metadata ?? {}) } as Record<string, unknown>
    if (stamp === null) {
      metadata.low_stock_alerted_at = ""
    } else {
      metadata.low_stock_alerted_at = stamp
    }
    await inventory.updateInventoryItems([{ id, metadata }])
  }
}
