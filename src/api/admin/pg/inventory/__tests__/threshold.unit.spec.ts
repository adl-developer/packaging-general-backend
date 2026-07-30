import { parseThreshold } from "../resolve"

describe("parseThreshold", () => {
  it("accepts a non-negative integer", () => {
    expect(parseThreshold({ threshold: 100 })).toBe(100)
  })

  it("accepts a numeric string, because form inputs send strings", () => {
    expect(parseThreshold({ threshold: "250" })).toBe(250)
  })

  it("accepts null to clear the threshold", () => {
    expect(parseThreshold({ threshold: null })).toBeNull()
  })

  it("treats an empty string as clearing", () => {
    expect(parseThreshold({ threshold: "" })).toBeNull()
  })

  it("rejects a negative number", () => {
    expect(parseThreshold({ threshold: -1 })).toBeUndefined()
  })

  it("rejects a non-numeric string", () => {
    expect(parseThreshold({ threshold: "many" })).toBeUndefined()
  })

  it("rejects a missing key", () => {
    expect(parseThreshold({})).toBeUndefined()
  })

  it("rejects a fractional threshold — stock is whole units", () => {
    expect(parseThreshold({ threshold: 10.5 })).toBeUndefined()
  })
})
