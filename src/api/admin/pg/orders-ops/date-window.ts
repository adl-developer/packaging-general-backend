/**
 * Pure date-window handling for the orders-ops list route.
 *
 * Directive-free and dependency-free so it is unit-testable without a Medusa
 * container, matching how `query-plan.ts` and `assignment-id-filter.ts` are
 * already split out of `route.ts`.
 *
 * ⚠ TIMEZONE: dates are interpreted as UTC. The admin builds them with
 * `toISOString().slice(0, 10)` (`admin/src/lib/date-range-math.ts`) and Medusa
 * stores `created_at` in UTC. Ghana is UTC+0, so there is no user-visible
 * skew — but do not "fix" this to local time on a machine that isn't.
 */

export type DateWindow = { gte?: Date; lte?: Date }

const YMD = /^\d{4}-\d{2}-\d{2}$/

function parseYmd(raw: string): Date | null {
  if (!YMD.test(raw)) return null
  const d = new Date(`${raw}T00:00:00.000Z`)
  if (Number.isNaN(d.getTime())) return null
  // Round-trip check: `2026-13-01` parses to a rolled-over date rather than
  // failing, so compare the normalised output back to the input.
  if (d.toISOString().slice(0, 10) !== raw) return null
  return d
}

/**
 * Validate `?start=`/`?end=` into a window, or explain the rejection.
 *
 * Both empty → `null`, meaning all time. The caller must skip id resolution
 * entirely in that case so an unscoped request costs nothing extra.
 */
export function parseDateWindow(
  start: string,
  end: string
):
  | { ok: true; value: DateWindow | null }
  | { ok: false; message: string } {
  if (!start && !end) {
    return { ok: true, value: null }
  }

  const window: DateWindow = {}

  if (start) {
    const gte = parseYmd(start)
    if (!gte) {
      return { ok: false, message: "start must be a YYYY-MM-DD date" }
    }
    window.gte = gte
  }

  if (end) {
    const parsed = parseYmd(end)
    if (!parsed) {
      return { ok: false, message: "end must be a YYYY-MM-DD date" }
    }
    // ⚠ INCLUSIVE of the whole end day. `$lte: <end>T00:00:00Z` silently drops
    // everything placed ON the end date — on the portal's 7-day default that
    // means today's orders never appear, which reads as "no orders today".
    window.lte = new Date(`${end}T23:59:59.999Z`)
  }

  if (window.gte && window.lte && window.gte > window.lte) {
    return { ok: false, message: "start must not be after end" }
  }

  return { ok: true, value: window }
}

/** The MikroORM `created_at` filter for a window. */
export function createdAtPredicate(w: DateWindow): Record<string, unknown> {
  const created_at: Record<string, Date> = {}
  if (w.gte) created_at.$gte = w.gte
  if (w.lte) created_at.$lte = w.lte
  return { created_at }
}

/**
 * Narrow an existing id scope by the window's ids.
 *
 * `null` means "no scope yet" (no `?q=`), so the window's ids become the scope
 * wholesale. Set-based on purpose: both inputs can be whole-dataset id lists.
 */
export function intersectIds(a: string[] | null, b: string[]): string[] {
  if (a === null) return b
  const inB = new Set(b)
  return a.filter((id) => inB.has(id))
}
