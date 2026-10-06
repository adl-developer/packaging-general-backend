/**
 * Pure aggregation for the admin Reservations screen.
 *
 * Kept free of the container and of query.graph so every rule here is
 * unit-testable. The route (./route.ts) does the I/O and hands raw rows in —
 * same split as the Inventory screen's ../inventory/aggregate.ts.
 *
 * ## Why a status exists at all
 *
 * Medusa's ReservationItem has NO status column: a reservation either exists
 * or it has been deleted. That is fine for stock arithmetic and useless for a
 * screen whose design carries a "Fulfilled / Released" counter and an
 * "All Statuses" filter.
 *
 * So closing a reservation SOFT-deletes it (Medusa's own
 * `softDeleteReservationItems`, which frees the reserved quantity exactly like
 * a hard delete) after stamping the OUTCOME onto its metadata. The row then
 * survives as history, and `deriveStatus` reads it back:
 *
 *   live  + line_item_id NULL  → "active"    (a staff hold)
 *   live  + line_item_id SET   → "order"     (committed to a customer order)
 *   soft-deleted + pg_outcome  → "fulfilled" | "released"
 *   soft-deleted, no outcome   → "closed"
 *
 * ⚠ That last case is NOT a defect and must keep its own label. Medusa
 * soft-deletes an order's reservations itself when the order is fulfilled or
 * cancelled (`deleteReservationItemsByLineItem` in
 * @medusajs/inventory/dist/services/inventory-module.js calls
 * `reservationItemService_.softDelete`), and those rows were never stamped by
 * us. Reporting them as "released" would credit our operators with an action
 * Medusa took on its own.
 */

/** Metadata keys we own on a ReservationItem. Namespaced so nothing here can
 *  collide with a key Medusa (or a future plugin) writes. */
export const OUTCOME_KEY = "pg_outcome"
export const CLOSED_AT_KEY = "pg_closed_at"
export const CLOSED_BY_KEY = "pg_closed_by"
/** Written at CREATE time by ../inventory/[variantId]/reserve/route.ts. */
export const HELD_BY_KEY = "held_by_name"

export type ReservationOutcome = "fulfilled" | "released"

export type ReservationStatus =
  | "active"
  | "order"
  | "fulfilled"
  | "released"
  | "closed"

export type RawReservation = {
  id: string
  inventory_item_id: string
  location_id?: string | null
  quantity?: unknown
  line_item_id?: string | null
  description?: string | null
  created_by?: string | null
  metadata?: Record<string, unknown> | null
  created_at?: string | Date | null
  deleted_at?: string | Date | null
}

/** What one inventory item resolves to in the catalog. Built by the route. */
export type ItemIndexEntry = {
  variant_id: string
  variant_title: string | null
  sku: string | null
  product_id: string
  product_title: string
  category: string | null
}

export type ReservationRow = {
  id: string
  status: ReservationStatus
  quantity: number
  /** Null when the reservation's inventory item is no longer in the catalog —
   *  see `UNKNOWN_PRODUCT_TITLE`. */
  product_id: string | null
  product_title: string
  variant_id: string | null
  variant_title: string | null
  sku: string | null
  category: string | null
  /** The hold's reason (ReservationItem.description). Null for order rows. */
  reason: string | null
  /** Display name of the staff member who placed the hold. */
  held_by: string | null
  /** Seq No. (Medusa display_id), when this reservation belongs to an order line. */
  order_display_id: number | null
  /** Customer-facing order number ("PG-ORD-7K2M9Q"), same condition. */
  order_number: string | null
  created_at: string | null
  closed_at: string | null
  closed_by: string | null
}

export type ReservationsPayload = {
  reservations: ReservationRow[]
  stats: {
    total: number
    active: number
    units_reserved: number
    closed: number
  }
  /** True when the reservation scan hit its cap — the figures above are a
   *  floor, not a complete total. Same posture as the Inventory screen's
   *  `stats.sampled`. */
  sampled: boolean
}

/**
 * A reservation whose inventory item no longer maps to a catalog product.
 *
 * Reachable in practice: the catalog was re-imported on 2026-07-23 and older
 * rows can point at variants that no longer exist (the same class of dead
 * reference that broke Reorder — see the reorder memory). The row still
 * represents real reserved stock, so it is shown rather than dropped; naming
 * it explicitly is what stops an operator reading a blank cell as a bug.
 */
export const UNKNOWN_PRODUCT_TITLE = "Unknown product"

export type RawProduct = {
  id: string
  title?: string | null
  categories?: { name?: string | null }[] | null
  variants?:
    | {
        id: string
        title?: string | null
        sku?: string | null
        /** Medusa link fieldAlias — a LIST even though a variant has one. */
        inventory?: { id: string }[] | null
      }[]
    | null
}

/**
 * inventory_item_id → catalog identity.
 *
 * Reservations only carry an inventory item id, so this is the hop that turns
 * one into something an operator can read. It lives here rather than in the
 * route because it is pure, and because the route's own module pulls in the
 * Medusa container.
 */
export function buildItemIndex(
  products: RawProduct[]
): Map<string, ItemIndexEntry> {
  const index = new Map<string, ItemIndexEntry>()

  for (const product of products) {
    const category = product.categories?.[0]?.name ?? null
    for (const variant of product.variants ?? []) {
      const inventoryItemId = variant.inventory?.[0]?.id
      // No inventory item = not stock-managed (the print-setup service
      // variants), so it can never be the subject of a reservation.
      if (!inventoryItemId) continue

      index.set(inventoryItemId, {
        variant_id: variant.id,
        variant_title: variant.title ?? null,
        sku: variant.sku ?? null,
        product_id: product.id,
        product_title: product.title ?? "-",
        category,
      })
    }
  }

  return index
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? n : 0
}

/** Dates arrive as Date from the module service and as strings over HTTP. */
function toIso(v: string | Date | null | undefined): string | null {
  if (!v) return null
  const d = v instanceof Date ? v : new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

function readString(
  metadata: Record<string, unknown> | null | undefined,
  key: string
): string | null {
  const raw = metadata?.[key]
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  // Blank is Medusa's own residue for a CLEARED metadata key (mergeMetadata
  // removes a key only when its value is exactly "") — never a real value.
  // Same guard as readThreshold in ../inventory/aggregate.ts.
  return trimmed === "" ? null : trimmed
}

export function deriveStatus(reservation: RawReservation): ReservationStatus {
  if (reservation.deleted_at) {
    const outcome = readString(reservation.metadata, OUTCOME_KEY)
    if (outcome === "fulfilled" || outcome === "released") return outcome
    // Soft-deleted by Medusa itself (order fulfilled/cancelled), or by a
    // release that predates the outcome stamp. See the module doc comment.
    return "closed"
  }
  return reservation.line_item_id ? "order" : "active"
}

/** Live statuses hold stock; closed ones do not. The one place that rule is
 *  written down, so the stat cards and the row rendering cannot disagree. */
export function isLive(status: ReservationStatus): boolean {
  return status === "active" || status === "order"
}

export type AggregateInput = {
  reservations: RawReservation[]
  /** inventory_item_id → catalog identity. */
  itemIndex: Map<string, ItemIndexEntry>
  /** line_item_id → Seq No. (display_id). */
  orderNumbers: Map<string, number>
  /** line_item_id → customer-facing order number. Optional (older callers). */
  orderCodes?: Map<string, string>
  /** Inclusive `YYYY-MM-DD` window over `created_at`, both optional. */
  start?: string
  end?: string
  sampled?: boolean
}

/**
 * ⚠ The window is applied to `created_at` — WHEN THE HOLD WAS PLACED, not
 * when it was closed. A reservation created before the window and released
 * inside it therefore does not appear. That is the reading that matches the
 * list itself ("reservations made in this period"); the screen says so under
 * the table rather than leaving an operator to infer it.
 */
export function inWindow(
  createdAt: string | null,
  start?: string,
  end?: string
): boolean {
  if (!start && !end) return true
  // A row with no creation date cannot be proved to be inside a window, and
  // silently keeping it would inflate every scoped count. Excluded, but only
  // once a window is actually set — with no window every row is in scope.
  if (!createdAt) return false
  if (start && createdAt < `${start}T00:00:00.000Z`) return false
  if (end && createdAt > `${end}T23:59:59.999Z`) return false
  return true
}

export function buildReservationsPayload(
  input: AggregateInput
): ReservationsPayload {
  const rows: ReservationRow[] = []

  for (const r of input.reservations) {
    const createdAt = toIso(r.created_at)
    if (!inWindow(createdAt, input.start, input.end)) continue

    const status = deriveStatus(r)
    const item = input.itemIndex.get(r.inventory_item_id)
    const lineItemId = r.line_item_id ?? null

    rows.push({
      id: r.id,
      status,
      quantity: num(r.quantity),
      product_id: item?.product_id ?? null,
      product_title: item?.product_title ?? UNKNOWN_PRODUCT_TITLE,
      variant_id: item?.variant_id ?? null,
      variant_title: item?.variant_title ?? null,
      sku: item?.sku ?? null,
      category: item?.category ?? null,
      // Medusa leaves `description` null on the reservations it creates for
      // order lines, so this is a staff hold's reason in practice.
      reason: r.description?.trim() ? r.description.trim() : null,
      held_by: readString(r.metadata, HELD_BY_KEY),
      order_display_id:
        lineItemId === null ? null : (input.orderNumbers.get(lineItemId) ?? null),
      order_number:
        lineItemId === null ? null : (input.orderCodes?.get(lineItemId) ?? null),
      created_at: createdAt,
      // Prefer OUR stamp over Medusa's `deleted_at`: they agree for a release
      // we performed, but only the stamp exists for a row we closed, and only
      // `deleted_at` exists for one Medusa closed itself.
      closed_at: readString(r.metadata, CLOSED_AT_KEY) ?? toIso(r.deleted_at),
      closed_by: readString(r.metadata, CLOSED_BY_KEY),
    })
  }

  // Newest first. The module service is asked for this order too, but sorting
  // here as well keeps the pure function's output independent of how the
  // caller happened to fetch — the unit tests rely on that.
  rows.sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))

  const live = rows.filter((r) => isLive(r.status))

  return {
    reservations: rows,
    stats: {
      total: rows.length,
      active: live.length,
      units_reserved: live.reduce((sum, r) => sum + r.quantity, 0),
      closed: rows.length - live.length,
    },
    sampled: input.sampled ?? false,
  }
}
