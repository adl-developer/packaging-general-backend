/**
 * Pure helpers for the stock History API (GET .../inventory/:variantId/history).
 * Kept free of the container so they are unit-testable; the route does I/O.
 */

export type HistoryRow = {
  id: string
  /** ISO timestamp. */
  at: string
  kind: string
  /** Signed units. */
  change: number
  /** Level right after, when known exactly (null for event-driven rows). */
  stocked_after: number | null
  note: string | null
  /** Staff name, or "System" for dispatches / the hourly check. */
  by: string | null
  order_id: string | null
  /** Admin "Seq No." */
  order_seq: number | null
  /** Customer-facing "PG-ORD-XXXXXX". */
  order_number: string | null
}

export function parseHistoryLimit(raw: unknown): number {
  const n = Number(raw)
  if (raw === undefined || !Number.isFinite(n)) return 50
  return Math.min(200, Math.max(1, Math.trunc(n)))
}

export function toHistoryRow(m: {
  id: string
  created_at: Date | string
  kind: string
  change: number
  stocked_after: number | null
  note: string | null
  actor_name: string | null
  order_id: string | null
  order_display_id: number | null
  order_number: string | null
}): HistoryRow {
  return {
    id: m.id,
    at: new Date(m.created_at).toISOString(),
    kind: m.kind,
    change: Number(m.change),
    stocked_after: m.stocked_after == null ? null : Number(m.stocked_after),
    note: m.note ?? null,
    by: m.actor_name ?? null,
    order_id: m.order_id ?? null,
    order_seq: m.order_display_id == null ? null : Number(m.order_display_id),
    order_number: m.order_number ?? null,
  }
}
