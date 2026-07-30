import { applyDelta, parseDelta } from "../stock-delta"

describe("applyDelta", () => {
  it("adds stock", () => {
    expect(applyDelta(500, 250)).toBe(750)
  })

  it("subtracts stock so a mistyped entry can be corrected", () => {
    expect(applyDelta(500, -200)).toBe(300)
  })

  it("clamps at zero rather than going negative", () => {
    expect(applyDelta(100, -500)).toBe(0)
  })
})

describe("parseDelta", () => {
  it("accepts a positive integer", () => {
    expect(parseDelta({ delta: 250 })).toBe(250)
  })

  it("accepts a negative integer", () => {
    expect(parseDelta({ delta: -50 })).toBe(-50)
  })

  it("accepts a numeric string", () => {
    expect(parseDelta({ delta: "250" })).toBe(250)
  })

  it("rejects zero — a no-op write should not be sent", () => {
    expect(parseDelta({ delta: 0 })).toBeUndefined()
  })

  it("rejects a fraction", () => {
    expect(parseDelta({ delta: 1.5 })).toBeUndefined()
  })

  it("rejects a missing key", () => {
    expect(parseDelta({})).toBeUndefined()
  })
})
