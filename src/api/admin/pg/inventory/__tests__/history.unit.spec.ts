import { parseHistoryLimit, toHistoryRow } from "../history"

describe("parseHistoryLimit", () => {
  it("defaults to 50", () => {
    expect(parseHistoryLimit(undefined)).toBe(50)
    expect(parseHistoryLimit("abc")).toBe(50)
  })
  it("clamps to 1..200", () => {
    expect(parseHistoryLimit("0")).toBe(1)
    expect(parseHistoryLimit("999")).toBe(200)
    expect(parseHistoryLimit("25")).toBe(25)
  })
})

describe("toHistoryRow", () => {
  it("maps a movement to the shape the History dialog renders", () => {
    expect(
      toHistoryRow({
        id: "stkmv_1",
        created_at: new Date("2026-10-15T17:16:42Z"),
        kind: "adjustment",
        change: -20,
        stocked_after: 1870,
        note: "Opening count correction",
        actor_name: "Ama",
        order_id: null,
        order_display_id: null,
        order_number: null,
      })
    ).toEqual({
      id: "stkmv_1",
      at: "2026-10-15T17:16:42.000Z",
      kind: "adjustment",
      change: -20,
      stocked_after: 1870,
      note: "Opening count correction",
      by: "Ama",
      order_id: null,
      order_seq: null,
      order_number: null,
    })
  })

  it("coerces numeric strings from the database", () => {
    const row = toHistoryRow({
      id: "x", created_at: "2026-10-15T08:06:54Z", kind: "sale_dispatched",
      change: "-10" as unknown as number, stocked_after: null, note: null, actor_name: "System",
      order_id: "order_1", order_display_id: "33" as unknown as number, order_number: "PG-ORD-AKMCVD",
    })
    expect(row).toMatchObject({ change: -10, stocked_after: null, order_seq: 33 })
  })
})
