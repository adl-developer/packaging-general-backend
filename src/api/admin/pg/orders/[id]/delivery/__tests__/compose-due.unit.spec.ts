import { composeDue } from "../compose-due"

describe("composeDue", () => {
  it("composes Accra wall-clock into a UTC instant (Ghana is UTC+0, no DST)", () => {
    expect(composeDue("2026-08-20", "09:30")).toBe("2026-08-20T09:30:00Z")
    expect(composeDue("2026-12-31", "23:59")).toBe("2026-12-31T23:59:00Z")
  })

  it.each([
    ["missing date", null, "09:30"],
    ["missing time", "2026-08-20", null],
    ["empty strings", "", ""],
    ["a 12h time", "2026-08-20", "9:30 AM"],
    ["an out-of-range hour", "2026-08-20", "25:00"],
    ["a non-ISO date", "20/08/2026", "09:30"],
    ["an impossible calendar date", "2026-02-30", "09:30"],
    ["a 13th month", "2026-13-01", "09:30"],
  ])("returns null for %s", (_label, date, time) => {
    expect(composeDue(date, time)).toBeNull()
  })
})

describe("composeDue: pickup Now (2026-09-25)", () => {
  it("sends Yango no due at all, so it searches for a courier straight away", () => {
    expect(composeDue("2026-09-25", "now")).toBeNull()
  })
})
