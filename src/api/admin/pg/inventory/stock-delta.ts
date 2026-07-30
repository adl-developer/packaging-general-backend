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
