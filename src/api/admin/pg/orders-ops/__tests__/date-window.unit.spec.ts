import {
  createdAtPredicate,
  intersectIds,
  parseDateWindow,
} from "../date-window"

describe("parseDateWindow", () => {
  it("returns null when neither bound is given — all time costs nothing", () => {
    const r = parseDateWindow("", "")
    expect(r).toEqual({ ok: true, value: null })
  })

  it("makes the end date INCLUSIVE of its whole day", () => {
    const r = parseDateWindow("2026-08-04", "2026-08-10")
    if (!r.ok || !r.value) throw new Error("expected a window")
    expect(r.value.gte?.toISOString()).toBe("2026-08-04T00:00:00.000Z")
    // ⚠ NOT T00:00:00 — that would drop every order placed ON the end date,
    // which on the 7-day default means today's orders vanish.
    expect(r.value.lte?.toISOString()).toBe("2026-08-10T23:59:59.999Z")
  })

  it("accepts a one-sided window", () => {
    const from = parseDateWindow("2026-08-04", "")
    expect(from.ok && from.value?.lte).toBeUndefined()
    const to = parseDateWindow("", "2026-08-10")
    expect(to.ok && to.value?.gte).toBeUndefined()
  })

  it("rejects a malformed date", () => {
    for (const bad of ["lastweek", "2026-8-4", "2026-13-01", "04/08/2026"]) {
      const r = parseDateWindow(bad, "")
      expect(r.ok).toBe(false)
    }
  })

  it("rejects a window that ends before it starts", () => {
    const r = parseDateWindow("2026-08-10", "2026-08-04")
    expect(r.ok).toBe(false)
  })
})

describe("createdAtPredicate", () => {
  it("emits only the bounds that exist", () => {
    const gte = new Date("2026-08-04T00:00:00.000Z")
    expect(createdAtPredicate({ gte })).toEqual({
      created_at: { $gte: gte },
    })
  })

  it("emits both bounds together", () => {
    const gte = new Date("2026-08-04T00:00:00.000Z")
    const lte = new Date("2026-08-10T23:59:59.999Z")
    expect(createdAtPredicate({ gte, lte })).toEqual({
      created_at: { $gte: gte, $lte: lte },
    })
  })
})

describe("intersectIds", () => {
  it("returns the window ids when there is no prior scope", () => {
    expect(intersectIds(null, ["a", "b"])).toEqual(["a", "b"])
  })

  it("intersects with an existing q scope", () => {
    expect(intersectIds(["a", "b", "c"], ["b", "c", "d"])).toEqual(["b", "c"])
  })

  it("returns empty when the two scopes do not overlap", () => {
    expect(intersectIds(["a"], ["b"])).toEqual([])
  })

  it("is O(n+m), not O(n*m) — a Set, not a nested scan", () => {
    const a = Array.from({ length: 20_000 }, (_, i) => `o${i}`)
    const b = Array.from({ length: 20_000 }, (_, i) => `o${i + 10_000}`)
    expect(intersectIds(a, b)).toHaveLength(10_000)
  })
})
