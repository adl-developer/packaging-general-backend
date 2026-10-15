import {
  applyDelta,
  parseDelta,
  parseExpectedStock,
  parseStockNote,
} from "../stock-delta"

describe("parseExpectedStock", () => {
  it("is undefined (no stale check) when the page sent none", () => {
    expect(parseExpectedStock({ delta: 5 })).toBeUndefined()
  })
  it("accepts a whole number of 0 or more, number or string", () => {
    expect(parseExpectedStock({ expected_stock: 1870 })).toBe(1870)
    expect(parseExpectedStock({ expected_stock: "0" })).toBe(0)
  })
  it("is null (invalid) for negatives, fractions and junk", () => {
    expect(parseExpectedStock({ expected_stock: -1 })).toBeNull()
    expect(parseExpectedStock({ expected_stock: 2.5 })).toBeNull()
    expect(parseExpectedStock({ expected_stock: "abc" })).toBeNull()
  })
})

describe("parseStockNote", () => {
  it("trims, and treats blank as no note", () => {
    expect(parseStockNote({ note: "  Opening count  " })).toBe("Opening count")
    expect(parseStockNote({ note: "   " })).toBeNull()
    expect(parseStockNote({})).toBeNull()
  })
  it("caps a long note at 200 characters", () => {
    expect(parseStockNote({ note: "x".repeat(500) })).toHaveLength(200)
  })
  it("ignores a non-string note", () => {
    expect(parseStockNote({ note: 42 })).toBeNull()
  })
})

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
