/** Resulting stock after a signed adjustment, floored at zero. */
export function applyDelta(current: number, delta: number): number {
  return Math.max(0, current + delta)
}

/**
 * `undefined` means the payload was invalid.
 *
 * Negative deltas are intentionally allowed: Medusa's location-level endpoint
 * sets an ABSOLUTE stocked_quantity, so without a way to subtract, a mistyped
 * 100000 would be permanent.
 */
export function parseDelta(
  body: Record<string, unknown>
): number | undefined {
  if (!("delta" in body)) return undefined
  const raw = body.delta
  const n = typeof raw === "string" ? Number(raw) : raw
  if (typeof n !== "number" || !Number.isInteger(n) || n === 0) return undefined
  return n
}

/**
 * The stock figure the page SHOWED when the operator typed their change.
 * `undefined` = not sent (no stale check); `null` = sent but invalid.
 * When valid, the route refuses the change if the level has moved since -
 * the guard against a stale page undoing a sale (2026-10-15).
 */
export function parseExpectedStock(
  body: Record<string, unknown>
): number | null | undefined {
  if (!("expected_stock" in body)) return undefined
  const raw = body.expected_stock
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return null
  return n
}

export const STOCK_NOTE_MAX = 200

/** Optional reason shown in the stock history. Blank -> null; capped. */
export function parseStockNote(body: Record<string, unknown>): string | null {
  const raw = body.note
  if (typeof raw !== "string") return null
  const note = raw.trim()
  return note ? note.slice(0, STOCK_NOTE_MAX) : null
}
