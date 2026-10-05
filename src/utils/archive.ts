import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { deleteLineItemsWorkflow } from "@medusajs/medusa/core-flows"

/**
 * Archive (2026-10-05, client request): retire a product or a single variant
 * WITHOUT deleting it — it leaves the storefront and the admin's main lists,
 * order history keeps rendering (order lines snapshot title/price/options),
 * stock and inventory items are untouched, and it can be restored.
 *
 * Unlike delete, archive is allowed for items that were ordered or sit in
 * open carts. The cart side is handled here: archived lines are REMOVED from
 * every open cart and the cart is flagged (`CART_ITEMS_REMOVED_KEY`) so the
 * storefront shows its "One or more products in your cart has changed."
 * notice. Leaving them would break the cart outright — Medusa refuses to
 * price or refresh a line whose product isn't published ("Variants … do not
 * exist or belong to a product that is not published").
 *
 * State lives in metadata (no migration): products and variants carry
 * `pg_archived` + who/when; an archived product is also set to `draft` (the
 * store API then hides it and Medusa refuses to add it to a cart) and
 * remembers the status to restore. Variants have no status, so the storefront
 * filters them and `api/store/carts/archived-variant-guard.ts` refuses them
 * at add-to-cart.
 */

export const ARCHIVED_KEY = "pg_archived"
export const CART_ITEMS_REMOVED_KEY = "pg_items_removed"

// ⚠ The storefront's `isDeadVariantError` (lib/cart-errors.ts) matches this
// wording ("option is no longer available") so the refusal is treated as a
// gone LINE, not a dead cart — reword both together or carts get cleared.
export const ARCHIVED_VARIANT_MESSAGE =
  "This option is no longer available. Please choose another."
export const ARCHIVE_ONLY_ACTIVE_VARIANT_MESSAGE =
  "This is the product's only active variant. Archive the whole product instead."
export const ARCHIVED_PRODUCT_EDIT_MESSAGE =
  "This product is archived. Unarchive it before making changes."

type Metadata = Record<string, unknown> | null | undefined
const RESTORABLE_STATUSES = ["draft", "published", "proposed", "rejected"] as const
export type RestorableStatus = (typeof RESTORABLE_STATUSES)[number]

export function isArchived(metadata: Metadata): boolean {
  return metadata?.[ARCHIVED_KEY] === true
}

/** Metadata to write when archiving. `statusBefore` only for products. */
export function archiveMetadata(
  stored: Metadata,
  actor: { name: string },
  now: Date,
  statusBefore?: string
): Record<string, unknown> {
  return {
    ...(stored ?? {}),
    [ARCHIVED_KEY]: true,
    pg_archived_at: now.toISOString(),
    pg_archived_by: actor.name,
    ...(statusBefore !== undefined ? { pg_status_before_archive: statusBefore } : {}),
  }
}

/** Metadata to write when unarchiving. Flags are cleared with falsy values:
 *  a shallow metadata merge can't delete keys, and `isArchived` reads only
 *  the literal `true`. */
export function unarchiveMetadata(stored: Metadata): Record<string, unknown> {
  return {
    ...(stored ?? {}),
    [ARCHIVED_KEY]: false,
    pg_archived_at: "",
    pg_archived_by: "",
    pg_status_before_archive: "",
  }
}

/** The status an unarchived product goes back to; draft when unknown (fail
 *  toward NOT republishing something nobody chose to publish). */
export function restoredStatus(metadata: Metadata): RestorableStatus {
  const before = metadata?.pg_status_before_archive
  return RESTORABLE_STATUSES.includes(before as RestorableStatus)
    ? (before as RestorableStatus)
    : "draft"
}

/** Drop archived variants from a product list (Inventory screen, stock-alert
 *  emails): retired options shouldn't show as stock to manage or raise
 *  low-stock alerts. Archived PRODUCTS are already gone from those reads —
 *  they query `status: "published"`. Requires `variants.metadata` selected. */
export function withoutArchivedVariants<
  P extends { variants?: { metadata?: unknown }[] | null },
>(products: P[]): P[] {
  return products.map((p) => ({
    ...p,
    variants: (p.variants ?? []).filter(
      (v) => !isArchived(v.metadata as Metadata)
    ),
  }))
}

/** Refuse archiving a product's last active variant — the product would stay
 *  listed with nothing purchasable. */
export function lastActiveVariantError(
  variants: { id: string; metadata?: Metadata }[],
  targetId: string
): string | null {
  const otherActive = variants.filter(
    (v) => v.id !== targetId && !isArchived(v.metadata)
  )
  return otherActive.length ? null : ARCHIVE_ONLY_ACTIVE_VARIANT_MESSAGE
}

/** Cart lines to delete, grouped by OPEN cart. */
export function planOpenCartRemovals(
  lines: { id: string; cart_id?: string | null; variant_id?: string | null }[],
  openCartIds: Set<string>
): Map<string, string[]> {
  const plan = new Map<string, string[]>()
  for (const line of lines) {
    if (!line.cart_id || !openCartIds.has(line.cart_id)) continue
    plan.set(line.cart_id, [...(plan.get(line.cart_id) ?? []), line.id])
  }
  return plan
}

type Logger = { info?: (m: string) => void; warn?: (m: string) => void }

/**
 * Remove every line holding one of `variantIds` from every OPEN cart, then
 * flag each touched cart so its owner sees the "cart has changed" notice.
 * Each cart goes through Medusa's `deleteLineItemsWorkflow` (cart lock +
 * re-pricing of the remaining lines). Never throws: one cart failing must not
 * undo or block the archive — it's logged and counted.
 *
 * ⚠ For a product archive, unpublish BEFORE calling this: from then on Medusa
 * itself refuses new adds, and the re-pricing step only sees the lines that
 * remain (the archived ones are deleted first), so nothing slips in between.
 */
export async function removeFromOpenCarts(
  container: MedusaContainer,
  variantIds: string[],
  logger?: Logger
): Promise<{ carts: number; lines: number; failedCarts: number }> {
  if (!variantIds.length) return { carts: 0, lines: 0, failedCarts: 0 }
  const cartService = container.resolve(Modules.CART)

  const lines = await cartService.listLineItems(
    { variant_id: variantIds },
    { select: ["id", "cart_id", "variant_id"], take: 5000 }
  )
  const cartIds = [...new Set(lines.map((l) => l.cart_id).filter(Boolean))] as string[]
  if (!cartIds.length) return { carts: 0, lines: 0, failedCarts: 0 }

  const carts = await cartService.listCarts(
    { id: cartIds },
    { select: ["id", "completed_at", "metadata"], take: 5000 }
  )
  const open = carts.filter((c) => !c.completed_at)
  const plan = planOpenCartRemovals(lines, new Set(open.map((c) => c.id)))

  let removed = 0
  let failed = 0
  for (const [cartId, ids] of plan) {
    try {
      await deleteLineItemsWorkflow(container).run({ input: { cart_id: cartId, ids } })
      const cart = open.find((c) => c.id === cartId)
      await cartService.updateCarts(cartId, {
        metadata: { ...(cart?.metadata ?? {}), [CART_ITEMS_REMOVED_KEY]: true },
      })
      removed += ids.length
    } catch (err) {
      failed++
      logger?.warn?.(
        `[archive] could not remove ${ids.length} line(s) from cart ${cartId}: ${
          (err as Error)?.message ?? err
        }`
      )
    }
  }
  logger?.info?.(
    `[archive] removed ${removed} line(s) from ${plan.size - failed} open cart(s)`
  )
  return { carts: plan.size - failed, lines: removed, failedCarts: failed }
}
