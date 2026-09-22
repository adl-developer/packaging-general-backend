import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  assembleStageCounts,
  assignmentMatchWhere,
  assignmentMissWhere,
  hasAssignmentFilter,
  hasMore,
  likePattern,
  looksLikeOrderNumber,
  orphanMatchesFilters,
  parsePageParams,
  parseSingleParam,
  parseWorkerFilter,
} from "../query-plan"

const ANY = { kind: "any" } as const
const UNASSIGNED = { kind: "unassigned" } as const
const USER = { kind: "user", id: "usr_1" } as const

describe("parsePageParams", () => {
  it("defaults to 20 rows from the top when both params are absent", () => {
    expect(parsePageParams(undefined, undefined)).toEqual({
      ok: true,
      value: { limit: DEFAULT_LIMIT, offset: 0 },
    })
  })

  it("treats an empty string as absent", () => {
    expect(parsePageParams("", "")).toEqual({
      ok: true,
      value: { limit: DEFAULT_LIMIT, offset: 0 },
    })
  })

  it("accepts the bounds themselves", () => {
    expect(parsePageParams("1", "0")).toEqual({
      ok: true,
      value: { limit: 1, offset: 0 },
    })
    expect(parsePageParams(String(MAX_LIMIT), "999")).toEqual({
      ok: true,
      value: { limit: MAX_LIMIT, offset: 999 },
    })
  })

  it("rejects a limit above the cap and names the bound", () => {
    const result = parsePageParams("101", undefined)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain("100")
      expect(result.message).toContain("limit")
    }
  })

  it("rejects zero, negative, fractional and non-numeric limits", () => {
    for (const bad of ["0", "-1", "20.5", "abc", "NaN", "Infinity"]) {
      expect(parsePageParams(bad, undefined).ok).toBe(false)
    }
  })

  it("rejects a negative or non-integer offset and names the bound", () => {
    const result = parsePageParams(undefined, "-1")
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain("offset")
      expect(result.message).toContain("0")
    }
    expect(parsePageParams(undefined, "1.5").ok).toBe(false)
    expect(parsePageParams(undefined, "later").ok).toBe(false)
  })

  it("rejects a repeated query param rather than picking one value", () => {
    expect(parsePageParams(["10", "50"], undefined).ok).toBe(false)
  })
})

describe("parseSingleParam", () => {
  it("reads absent as no filter", () => {
    expect(parseSingleParam("q", undefined)).toEqual({ ok: true, value: "" })
    expect(parseSingleParam("q", null)).toEqual({ ok: true, value: "" })
  })

  it("trims a normal value", () => {
    expect(parseSingleParam("q", "  kraft box ")).toEqual({
      ok: true,
      value: "kraft box",
    })
  })

  it("rejects a repeated param instead of trimming an array (a 500)", () => {
    const result = parseSingleParam("q", ["a", "b"])
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain("q")
      expect(result.message).toContain("once")
    }
  })

  it("rejects a repeated worker instead of quietly $in-ing both", () => {
    expect(parseSingleParam("worker", ["usr_1", "usr_2"]).ok).toBe(false)
  })

  it("rejects a non-string (e.g. ?q[a]=b object syntax)", () => {
    expect(parseSingleParam("q", { a: "b" }).ok).toBe(false)
  })
})

describe("hasMore", () => {
  it("is false on the only page", () => {
    expect(hasMore(3, 0, 3)).toBe(false)
  })

  it("is true while rows remain", () => {
    expect(hasMore(45, 0, 20)).toBe(true)
    expect(hasMore(45, 20, 20)).toBe(true)
  })

  it("is false on the last page of an exact multiple of the limit", () => {
    // 40 rows, 20 per page: page 2 ends exactly on the total.
    expect(hasMore(40, 20, 20)).toBe(false)
  })

  it("is false for an empty result", () => {
    expect(hasMore(0, 0, 0)).toBe(false)
  })
})

describe("parseWorkerFilter", () => {
  it("reads absent, unassigned and a user id", () => {
    expect(parseWorkerFilter(undefined)).toEqual(ANY)
    expect(parseWorkerFilter("")).toEqual(ANY)
    expect(parseWorkerFilter("unassigned")).toEqual(UNASSIGNED)
    expect(parseWorkerFilter("usr_1")).toEqual(USER)
  })
})

describe("orphanMatchesFilters — an order with NO assignment row", () => {
  it("matches the unfiltered view", () => {
    expect(orphanMatchesFilters("", ANY)).toBe(true)
  })

  it("matches stage=new — the default operations view", () => {
    expect(orphanMatchesFilters("new", ANY)).toBe(true)
  })

  it("matches worker=unassigned", () => {
    expect(orphanMatchesFilters("", UNASSIGNED)).toBe(true)
    expect(orphanMatchesFilters("new", UNASSIGNED)).toBe(true)
  })

  it("does not match any other stage", () => {
    for (const stage of [
      "in_progress",
      "ready_for_delivery",
      "delivered",
      "cancelled",
    ] as const) {
      expect(orphanMatchesFilters(stage, ANY)).toBe(false)
    }
  })

  it("does not match a named worker — nobody has claimed it", () => {
    expect(orphanMatchesFilters("", USER)).toBe(false)
    expect(orphanMatchesFilters("new", USER)).toBe(false)
  })
})

describe("hasAssignmentFilter", () => {
  it("is false only when neither filter narrows anything", () => {
    expect(hasAssignmentFilter("", ANY)).toBe(false)
    expect(hasAssignmentFilter("new", ANY)).toBe(true)
    expect(hasAssignmentFilter("", UNASSIGNED)).toBe(true)
    expect(hasAssignmentFilter("", USER)).toBe(true)
  })
})

describe("assignmentMatchWhere", () => {
  it("is empty with no filters", () => {
    expect(assignmentMatchWhere("", ANY)).toEqual({})
  })

  it("filters on stage, on a null assignee, and on a named assignee", () => {
    expect(assignmentMatchWhere("delivered", ANY)).toEqual({
      stage: "delivered",
    })
    expect(assignmentMatchWhere("", UNASSIGNED)).toEqual({
      assigned_to_id: null,
    })
    expect(assignmentMatchWhere("in_progress", USER)).toEqual({
      stage: "in_progress",
      assigned_to_id: "usr_1",
    })
  })
})

describe("assignmentMissWhere", () => {
  it("is null when no filter is active — nothing is excluded", () => {
    expect(assignmentMissWhere("", ANY)).toBeNull()
  })

  it("excludes every row that is not stage new", () => {
    expect(assignmentMissWhere("new", ANY)).toEqual({
      stage: { $ne: "new" },
    })
  })

  it("excludes every row that has an assignee", () => {
    expect(assignmentMissWhere("", UNASSIGNED)).toEqual({
      assigned_to_id: { $ne: null },
    })
  })

  it("de-Morgans the two together: NOT(new AND unassigned)", () => {
    expect(assignmentMissWhere("new", UNASSIGNED)).toEqual({
      $or: [{ stage: { $ne: "new" } }, { assigned_to_id: { $ne: null } }],
    })
  })
})

describe("likePattern", () => {
  it("wraps the term in wildcards", () => {
    expect(likePattern("box")).toBe("%box%")
  })

  it("escapes the caller's own wildcards so 50% isn't a match-everything", () => {
    expect(likePattern("50%")).toBe("%50\\%%")
    expect(likePattern("a_b")).toBe("%a\\_b%")
    expect(likePattern("back\\slash")).toBe("%back\\\\slash%")
  })
})

describe("looksLikeOrderNumber", () => {
  it("accepts the real order-number shapes", () => {
    expect(looksLikeOrderNumber("PG-2026-002")).toBe(true)
    expect(looksLikeOrderNumber("pg-2026-2")).toBe(true)
    expect(looksLikeOrderNumber("PG-19")).toBe(true)
    expect(looksLikeOrderNumber("19")).toBe(true)
  })

  it("rejects product text so a size search doesn't pull in an order number", () => {
    expect(looksLikeOrderNumber("800ml box")).toBe(false)
    expect(looksLikeOrderNumber("kraft")).toBe(false)
    expect(looksLikeOrderNumber("ama@example.com")).toBe(false)
  })

  it("rejects a term with no digits at all", () => {
    expect(looksLikeOrderNumber("pg")).toBe(false)
    expect(looksLikeOrderNumber("")).toBe(false)
  })
})

describe("assembleStageCounts", () => {
  const base = {
    new: 3,
    in_progress: 2,
    ready_for_delivery: 1,
    ready_for_pickup: 0,
    scheduled: 0,
    in_transit: 0,
    delivered: 5,
    cancelled: 0,
  }

  it("folds orders with no assignment row into new", () => {
    expect(assembleStageCounts(base, 7, true).new).toBe(10)
  })

  it("leaves the other stages untouched", () => {
    const out = assembleStageCounts(base, 7, true)
    expect(out.in_progress).toBe(2)
    expect(out.delivered).toBe(5)
  })

  it("ignores them when the worker filter excludes them", () => {
    expect(assembleStageCounts(base, 7, false).new).toBe(3)
  })

  it("clamps a negative orphan count (a stray row for a deleted order)", () => {
    expect(assembleStageCounts(base, -4, true).new).toBe(3)
  })

  it("does not mutate its input", () => {
    assembleStageCounts(base, 7, true)
    expect(base.new).toBe(3)
  })
})
