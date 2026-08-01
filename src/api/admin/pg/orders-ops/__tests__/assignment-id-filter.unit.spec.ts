import type { OrderStage } from "../../../../../modules/order-ops/models/order-assignment"
import {
  resolveAssignmentIdFilter,
  type AssignmentFilters,
  type IdFilter,
  type WorkerFilter,
} from "../query-plan"

/**
 * `resolveAssignmentIdFilter` is where the individually-tested predicates get
 * COMPOSED: which branch runs, what the `order_assignment` table is asked for,
 * how that answer is intersected with `q`, and when the result is "nothing can
 * match". Every predicate test in `query-plan.unit.spec.ts` still passes if a
 * branch here is inverted — and an inverted branch shows staff the wrong set of
 * orders on the screen they use daily. Hence this file.
 *
 * The stub is a real (tiny) evaluator rather than a canned return value, so
 * each case asserts the thing that actually matters: whether an order that
 * MATCHES the filters, one that does NOT, and one with NO assignment row at
 * all each survive the id filter that comes out.
 */

const ANY: WorkerFilter = { kind: "any" }
const UNASSIGNED: WorkerFilter = { kind: "unassigned" }
const USER: WorkerFilter = { kind: "user", id: "usr_1" }

type Row = {
  order_id: string
  stage: OrderStage
  assigned_to_id: string | null
}

const row = (
  order_id: string,
  stage: OrderStage,
  assigned_to_id: string | null
): Row => ({ order_id, stage, assigned_to_id })

/** The subset of Medusa's filter syntax this route actually emits. Anything
 *  else throws, so a silently-unsupported operator can't read as "no match". */
function matchesWhere(r: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "$or") {
      return (cond as Record<string, unknown>[]).some((c) => matchesWhere(r, c))
    }
    const actual = (r as unknown as Record<string, unknown>)[key]
    if (Array.isArray(cond)) {
      return cond.includes(actual)
    }
    if (cond !== null && typeof cond === "object") {
      const ops = Object.keys(cond as object)
      if (ops.length === 1 && ops[0] === "$ne") {
        return actual !== (cond as { $ne: unknown }).$ne
      }
      throw new Error(`unsupported operator in where: ${JSON.stringify(cond)}`)
    }
    return actual === cond
  })
}

function stub(rows: Row[]) {
  const calls: Record<string, unknown>[] = []
  const listAssignments = async (where: Record<string, unknown>) => {
    calls.push(where)
    return rows
      .filter((r) => matchesWhere(r, where))
      .map((r) => ({ order_id: r.order_id }))
  }
  return { listAssignments, calls }
}

/** Does the resulting filter let this order through to the order query? */
function admits(filter: IdFilter, orderId: string): boolean {
  switch (filter.kind) {
    case "all":
      return true
    case "none":
      return false
    case "constrained":
      return Array.isArray(filter.value)
        ? filter.value.includes(orderId)
        : !filter.value.$nin.includes(orderId)
  }
}

const MATCH = "ord_match"
const MISS = "ord_miss"
/** No `order_assignment` row at all — implicitly stage "new" and unassigned. */
const ORPHAN = "ord_orphan"

type Case = {
  name: string
  filters: AssignmentFilters
  rows: Row[]
  /** The assignment-table where-clause expected, or null for "never asked". */
  where: Record<string, unknown> | null
  admits: { match: boolean; miss: boolean; orphan: boolean }
}

const CASES: Case[] = [
  {
    name: "no filters → every order, no assignment read at all",
    filters: { stage: "", worker: ANY },
    rows: [row(MATCH, "new", null), row(MISS, "delivered", "usr_2")],
    where: null,
    admits: { match: true, miss: true, orphan: true },
  },
  {
    name: "stage=new → blacklist the rows that are NOT new",
    filters: { stage: "new", worker: ANY },
    rows: [row(MATCH, "new", null), row(MISS, "delivered", null)],
    where: { stage: { $ne: "new" } },
    admits: { match: true, miss: false, orphan: true },
  },
  {
    name: "stage=delivered → whitelist the rows that ARE delivered",
    filters: { stage: "delivered", worker: ANY },
    rows: [row(MATCH, "delivered", null), row(MISS, "new", null)],
    where: { stage: "delivered" },
    admits: { match: true, miss: false, orphan: false },
  },
  {
    name: "worker=unassigned → blacklist the rows that HAVE an assignee",
    filters: { stage: "", worker: UNASSIGNED },
    rows: [row(MATCH, "delivered", null), row(MISS, "new", "usr_1")],
    where: { assigned_to_id: { $ne: null } },
    admits: { match: true, miss: false, orphan: true },
  },
  {
    name: "worker=usr_1 → whitelist that worker's rows",
    filters: { stage: "", worker: USER },
    rows: [row(MATCH, "new", "usr_1"), row(MISS, "new", "usr_2")],
    where: { assigned_to_id: "usr_1" },
    admits: { match: true, miss: false, orphan: false },
  },
  {
    name: "stage=new + worker=unassigned → blacklist the de-Morgan'd $or",
    filters: { stage: "new", worker: UNASSIGNED },
    rows: [row(MATCH, "new", null), row(MISS, "new", "usr_1")],
    where: { $or: [{ stage: { $ne: "new" } }, { assigned_to_id: { $ne: null } }] },
    admits: { match: true, miss: false, orphan: true },
  },
  {
    name: "stage=new + worker=usr_1 → whitelist (a row-less order is nobody's)",
    filters: { stage: "new", worker: USER },
    rows: [row(MATCH, "new", "usr_1"), row(MISS, "new", null)],
    where: { stage: "new", assigned_to_id: "usr_1" },
    admits: { match: true, miss: false, orphan: false },
  },
  {
    name: "stage=delivered + worker=unassigned → whitelist (not implicitly new)",
    filters: { stage: "delivered", worker: UNASSIGNED },
    rows: [row(MATCH, "delivered", null), row(MISS, "delivered", "usr_1")],
    where: { stage: "delivered", assigned_to_id: null },
    admits: { match: true, miss: false, orphan: false },
  },
]

describe("resolveAssignmentIdFilter — all eight filter combinations", () => {
  it.each(CASES)("$name", async (c) => {
    const { listAssignments, calls } = stub(c.rows)
    const filter = await resolveAssignmentIdFilter(
      listAssignments,
      c.filters,
      null
    )

    if (c.where === null) {
      expect(calls).toHaveLength(0)
    } else {
      expect(calls).toEqual([c.where])
    }

    expect(admits(filter, MATCH)).toBe(c.admits.match)
    expect(admits(filter, MISS)).toBe(c.admits.miss)
    expect(admits(filter, ORPHAN)).toBe(c.admits.orphan)
  })
})

describe("resolveAssignmentIdFilter — intersection with a `q` search", () => {
  const SEARCH = [MATCH, MISS, ORPHAN]

  it("passes the search ids straight through when nothing else filters", async () => {
    const { listAssignments, calls } = stub([])
    const filter = await resolveAssignmentIdFilter(
      listAssignments,
      { stage: "", worker: ANY },
      SEARCH
    )
    expect(calls).toHaveLength(0)
    expect(filter).toEqual({ kind: "constrained", value: SEARCH })
  })

  it("scopes the blacklist read to the search ids and subtracts in JS", async () => {
    const { listAssignments, calls } = stub([
      row(MATCH, "new", null),
      row(MISS, "delivered", null),
      // Out of the search scope entirely — must not be read, must not be
      // subtracted, and must not reappear in the result.
      row("ord_elsewhere", "delivered", null),
    ])
    const filter = await resolveAssignmentIdFilter(
      listAssignments,
      { stage: "new", worker: ANY },
      SEARCH
    )

    expect(calls).toEqual([
      { order_id: SEARCH, stage: { $ne: "new" } },
    ])
    // A plain $in list, never an $nin — the order query only ever gets ids
    // that are already inside the search scope.
    expect(filter).toEqual({ kind: "constrained", value: [MATCH, ORPHAN] })
    expect(admits(filter, "ord_elsewhere")).toBe(false)
  })

  it("scopes the whitelist read to the search ids too", async () => {
    const { listAssignments, calls } = stub([
      row(MATCH, "delivered", null),
      row("ord_elsewhere", "delivered", null),
    ])
    const filter = await resolveAssignmentIdFilter(
      listAssignments,
      { stage: "delivered", worker: ANY },
      SEARCH
    )
    expect(calls).toEqual([{ order_id: SEARCH, stage: "delivered" }])
    expect(filter).toEqual({ kind: "constrained", value: [MATCH] })
  })
})

describe("resolveAssignmentIdFilter — the empty result short-circuit", () => {
  it("returns kind:none when a worker has no orders at all", async () => {
    const { listAssignments } = stub([row(MISS, "new", "usr_2")])
    const filter = await resolveAssignmentIdFilter(
      listAssignments,
      { stage: "", worker: USER },
      null
    )
    expect(filter).toEqual({ kind: "none" })
  })

  it("returns kind:none when the blacklist excludes every search hit", async () => {
    const { listAssignments } = stub([
      row(MATCH, "delivered", null),
      row(MISS, "cancelled", null),
    ])
    const filter = await resolveAssignmentIdFilter(
      listAssignments,
      { stage: "new", worker: ANY },
      [MATCH, MISS]
    )
    expect(filter).toEqual({ kind: "none" })
  })

  it("returns kind:all (not none) when a blacklist excludes nothing", async () => {
    // No search term, and every row already matches: there is nothing to
    // exclude, so the order query must run UNCONSTRAINED — returning `none`
    // here would empty the default operations screen.
    const { listAssignments } = stub([row(MATCH, "new", null)])
    const filter = await resolveAssignmentIdFilter(
      listAssignments,
      { stage: "new", worker: ANY },
      null
    )
    expect(filter).toEqual({ kind: "all" })
  })
})

describe("resolveAssignmentIdFilter — the unrepresentable negation", () => {
  it("throws rather than silently excluding nothing", async () => {
    // Unreachable through the real parser today; this is the shape a future
    // WorkerFilter variant would arrive in. The old code treated a missing
    // negation as "exclude nothing" and returned the WHOLE order table under a
    // filtered UI — failing open with invented scope. It must crash instead.
    const { listAssignments } = stub([])
    await expect(
      resolveAssignmentIdFilter(
        listAssignments,
        {
          stage: "",
          worker: { kind: "nobody" } as unknown as WorkerFilter,
        },
        null
      )
    ).rejects.toThrow(/no negation form/)
  })
})
