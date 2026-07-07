/**
 * Customer-facing order-number format: "PG-YYYY-XXX" (e.g. PG-2026-019),
 * where YYYY is the order's placement year and XXX is the Medusa display_id
 * zero-padded to 3 digits (grows naturally past 999).
 *
 * Single source of truth for the backend — SMS, email, order-lookup, and the
 * admin extensions all format through here. The storefront mirrors this in
 * storefront/src/lib/order-number.ts; keep the two in sync.
 */

export function formatOrderNumber(
  displayId: number | string | null | undefined,
  createdAt: string | Date | null | undefined,
  fallbackOrderId?: string
): string {
  if (displayId == null) {
    // Degenerate case (display_id missing) — keep the legacy id-suffix form.
    return `PG-${(fallbackOrderId || "").slice(-8).toUpperCase()}`
  }
  const year = createdAt
    ? new Date(createdAt).getFullYear()
    : new Date().getFullYear()
  return `PG-${year}-${String(displayId).padStart(3, "0")}`
}

/**
 * Extract the display_id from any order-number the customer might type:
 * "PG-2026-019", "pg-2026-19", legacy "PG-19", or a bare "19". The display_id
 * is the LAST run of digits — the year group (when present) is ignored.
 * Returns null when the input contains no digits.
 */
export function parseOrderNumberToDisplayId(input: string): number | null {
  const groups = input.match(/\d+/g)
  if (!groups || groups.length === 0) {
    return null
  }
  const displayId = parseInt(groups[groups.length - 1], 10)
  return Number.isNaN(displayId) ? null : displayId
}
