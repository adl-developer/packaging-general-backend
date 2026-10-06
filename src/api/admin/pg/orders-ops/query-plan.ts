import type { OrderStage } from "../../../../modules/order-ops/models/order-assignment"

/**
 * Pure decision logic behind `GET /admin/pg/orders-ops`.
 *
 * All of it is here rather than inline in the route so the two things that are
 * easy to get quietly wrong — page-param bounds, and whether an order with NO
 * `order_assignment` row belongs in a filtered result — are unit-testable
 * without a database. See `__tests__/query-plan.unit.spec.ts`.
 *
 * ⚠ THE RULE THAT DRIVES EVERYTHING HERE: an order with no assignment row is
 * implicitly stage "new" and unassigned. `subscribers/order-ops-init.ts`
 * creates the row on `order.placed` and `scripts/backfill-order-assignments.ts`
 * fills the gap for older orders, but the route must NOT assume either has
 * run — a subscriber that failed once, or a not-yet-run backfill, must not
 * make orders disappear from the default operations view.
 */

export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 100

export type PageParams = { limit: number; offset: number }

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string }

/**
 * A text query param that must appear at most once.
 *
 * Express turns `?q=a&q=b` into an ARRAY. Every consumer downstream assumes a
 * string: `.trim()` on an array throws (a 500 on a hand-edited URL), and a
 * repeated `?worker=` silently became an `$in` over two ids — a result that
 * matches neither of the two filters the URL claims. `limit`/`offset` already
 * reject repeats rather than picking one; this makes the text params agree.
 *
 * Absent reads as "" (no filter), which is what every caller here means by it.
 */
export function parseSingleParam(
  name: string,
  raw: unknown
): ParseResult<string> {
  if (raw === undefined || raw === null) {
    return { ok: true, value: "" }
  }
  if (Array.isArray(raw)) {
    return { ok: false, message: `${name} must be given at most once` }
  }
  if (typeof raw !== "string") {
    return { ok: false, message: `${name} must be a single text value` }
  }
  return { ok: true, value: raw.trim() }
}

/**
 * A numeric query param: absent (or empty) falls back, anything that isn't a
 * clean number is rejected rather than coerced. Express gives repeated params
 * as arrays, which `String()` turns into "1,2" → NaN → rejected, which is what
 * we want (silently honouring one of two conflicting values is worse).
 */
function readNumber(raw: unknown, fallback: number): number | null {
  if (raw === undefined || raw === null) {
    return fallback
  }
  const text = String(raw).trim()
  if (text === "") {
    return fallback
  }
  const n = Number(text)
  return Number.isFinite(n) ? n : null
}

/**
 * `limit`/`offset` for the orders page. The upper bound is named in the 400 so
 * a caller who asked for 500 learns what the ceiling actually is instead of
 * silently receiving 100.
 */
export function parsePageParams(
  rawLimit: unknown,
  rawOffset: unknown
): ParseResult<PageParams> {
  const limit = readNumber(rawLimit, DEFAULT_LIMIT)
  if (limit === null || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return {
      ok: false,
      message: `limit must be an integer between 1 and ${MAX_LIMIT}`,
    }
  }

  const offset = readNumber(rawOffset, 0)
  if (offset === null || !Number.isInteger(offset) || offset < 0) {
    return { ok: false, message: "offset must be an integer of 0 or greater" }
  }

  return { ok: true, value: { limit, offset } }
}

/** True when at least one further page exists after the one just returned. */
export function hasMore(
  total: number,
  offset: number,
  returned: number
): boolean {
  return offset + returned < total
}

export type WorkerFilter =
  | { kind: "any" }
  | { kind: "unassigned" }
  | { kind: "user"; id: string }

export function parseWorkerFilter(raw: string | undefined): WorkerFilter {
  if (!raw) {
    return { kind: "any" }
  }
  if (raw === "unassigned") {
    return { kind: "unassigned" }
  }
  return { kind: "user", id: raw }
}

/**
 * Does an order with NO assignment row satisfy these filters?
 *
 * It is implicitly stage "new" and unassigned, so: yes for "all stages" or
 * "new", and yes for "all workers" or "unassigned". A named worker never
 * matches — nobody has claimed it.
 *
 * This is the single most important predicate in the file. Getting it wrong
 * empties the default operations screen of every untouched order.
 */
export function orphanMatchesFilters(
  stage: OrderStage | "",
  worker: WorkerFilter
): boolean {
  return (stage === "" || stage === "new") && worker.kind !== "user"
}

/** True when either filter actually narrows anything. */
export function hasAssignmentFilter(
  stage: OrderStage | "",
  worker: WorkerFilter
): boolean {
  return stage !== "" || worker.kind !== "any"
}

/**
 * The `order_assignment` predicate for rows that MATCH the filters — used to
 * build the order-id whitelist when orders without a row are excluded anyway.
 */
export function assignmentMatchWhere(
  stage: OrderStage | "",
  worker: WorkerFilter
): Record<string, unknown> {
  const where: Record<string, unknown> = {}
  if (stage !== "") {
    where.stage = stage
  }
  if (worker.kind === "unassigned") {
    where.assigned_to_id = null
  } else if (worker.kind === "user") {
    where.assigned_to_id = worker.id
  }
  return where
}

/**
 * The `order_assignment` predicate for rows that DON'T match — the negation of
 * `assignmentMatchWhere`, used when orders without a row DO match (see
 * `orphanMatchesFilters`).
 *
 * Excluding the misses instead of including the matches is what makes
 * `?stage=new` return untouched orders: they have no row, so they can't be in
 * an include list, but they're equally not in the exclude list.
 *
 * Returns null when NO negation could be built. Today that only happens when
 * no filter is active (nothing to exclude), but the two readings are not the
 * same thing and `null` cannot tell them apart — so `resolveAssignmentIdFilter`
 * THROWS on a null it did not expect rather than treating it as "exclude
 * nothing", which would silently return the whole table under a filtered UI.
 */
export function assignmentMissWhere(
  stage: OrderStage | "",
  worker: WorkerFilter
): Record<string, unknown> | null {
  const negations: Record<string, unknown>[] = []
  if (stage === "new") {
    negations.push({ stage: { $ne: "new" } })
  }
  if (worker.kind === "unassigned") {
    negations.push({ assigned_to_id: { $ne: null } })
  }
  if (negations.length === 0) {
    return null
  }
  // NOT (stage = new AND unassigned) === (stage != new) OR (assigned)
  return negations.length === 1 ? negations[0] : { $or: negations }
}

/**
 * Escape a user's search text for a Postgres ILIKE pattern, so a customer
 * searching "50%" doesn't get a wildcard and match everything.
 */
export function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
}

/**
 * Should the search term also be tried as a Seq No. / legacy order number →
 * `display_id`? ("12", "#12", "PG-2026-012".)
 *
 * Only when it's plausibly one. `parseLegacyOrderNumber` takes the last
 * run of digits from ANY string, so without this guard a product search for
 * "800ml box" would additionally pull in order #800 — a result the operator
 * has no way to explain.
 */
export function looksLikeOrderNumber(term: string): boolean {
  return /\d/.test(term) && /^[pg#\d\s-]+$/i.test(term)
}

/**
 * Per-stage totals for the whole filtered set.
 *
 * `perStage` counts real assignment rows; `orphans` is how many orders in the
 * same scope have no row at all. Those are stage "new" by definition, so they
 * are folded into `new` — but only when the active worker filter admits them.
 *
 * The clamp guards the one way `orphans` can arrive negative: a stray
 * assignment row whose order was deleted makes the assignment count exceed the
 * order count. A negative "New" would be visibly absurd; silently dropping to
 * zero is the honest floor.
 */
export function assembleStageCounts(
  perStage: Record<OrderStage, number>,
  orphans: number,
  orphansInScope: boolean
): Record<OrderStage, number> {
  const out = { ...perStage }
  if (orphansInScope) {
    out.new += Math.max(0, orphans)
  }
  return out
}

export type AssignmentFilters = {
  stage: OrderStage | ""
  worker: WorkerFilter
}

/** The one database read the composition below needs: `order_assignment` rows
 *  matching a where-clause, narrowed to their `order_id`. A callback rather
 *  than the module service so the composition is testable with a stub — see
 *  `__tests__/assignment-id-filter.unit.spec.ts`. */
export type ListAssignmentOrderIds = (
  where: Record<string, unknown>
) => Promise<{ order_id: string }[]>

export type IdFilter =
  /** No constraint — every order qualifies. */
  | { kind: "all" }
  /** Nothing can match; skip the order query entirely. */
  | { kind: "none" }
  /** Pass straight to `filters.id` — either an $in list or an $nin operator. */
  | { kind: "constrained"; value: string[] | { $nin: string[] } }

/**
 * Turn the stage/worker filters (plus any `q` id set) into a filter for the
 * paginated order query.
 *
 * This is where the tested predicates above get COMPOSED: which branch runs,
 * what where-clause the assignment table is asked for, how the result is
 * intersected with `q`, and when the answer is "nothing can match". An
 * inverted branch here yields the wrong set on the screen staff use daily
 * while every predicate test still passes, which is why it lives in this file
 * — behind a `listAssignments` callback — rather than inline in the route.
 *
 * The blacklist branch is what keeps orders with NO assignment row in the
 * `new`/`unassigned` results: they aren't in any assignment table row, so
 * "every order EXCEPT the assignment rows that miss" includes them.
 */
export async function resolveAssignmentIdFilter(
  listAssignments: ListAssignmentOrderIds,
  filters: AssignmentFilters,
  searchIds: string[] | null
): Promise<IdFilter> {
  const scope = searchIds ? { order_id: searchIds } : {}

  if (!hasAssignmentFilter(filters.stage, filters.worker)) {
    return searchIds
      ? { kind: "constrained", value: searchIds }
      : { kind: "all" }
  }

  if (orphanMatchesFilters(filters.stage, filters.worker)) {
    const miss = assignmentMissWhere(filters.stage, filters.worker)
    if (!miss) {
      // Unreachable for the three admissible (stage, worker) pairs that reach
      // here today. It becomes reachable the moment someone adds a WorkerFilter
      // variant or a stage without teaching `assignmentMissWhere` its negation
      // — and the old behaviour then was to exclude nothing, i.e. return EVERY
      // order under a UI claiming a filter. Crash instead of lying.
      throw new Error(
        `orders-ops: no negation form for stage=${filters.stage || "(any)"} worker=${filters.worker.kind}`
      )
    }
    const misses = await listAssignments({ ...scope, ...miss })
    const excluded = new Set(misses.map((m) => m.order_id))

    if (searchIds) {
      // Subtract in JS so the order query only ever needs a plain $in list.
      const kept = searchIds.filter((id) => !excluded.has(id))
      return kept.length
        ? { kind: "constrained", value: kept }
        : { kind: "none" }
    }
    return excluded.size
      ? { kind: "constrained", value: { $nin: Array.from(excluded) } }
      : { kind: "all" }
  }

  const matches = await listAssignments({
    ...scope,
    ...assignmentMatchWhere(filters.stage, filters.worker),
  })
  const ids = Array.from(new Set(matches.map((m) => m.order_id)))
  return ids.length ? { kind: "constrained", value: ids } : { kind: "none" }
}
