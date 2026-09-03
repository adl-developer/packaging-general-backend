import { parseArkeselCallback, tokenMatches } from "../callback"

describe("parseArkeselCallback", () => {
  it("returns the sms id and a lower-cased status", () => {
    expect(parseArkeselCallback({ sms_id: "9b75-uuid", status: "DELIVERED" })).toEqual({
      smsId: "9b75-uuid",
      status: "delivered",
    })
  })

  it("returns null when sms_id or status is missing or empty", () => {
    expect(parseArkeselCallback({ status: "DELIVERED" })).toBeNull()
    expect(parseArkeselCallback({ sms_id: "x" })).toBeNull()
    expect(parseArkeselCallback({ sms_id: "", status: "DELIVERED" })).toBeNull()
    expect(parseArkeselCallback({})).toBeNull()
  })

  it("returns null for non-string values (express can parse repeated params as arrays)", () => {
    expect(parseArkeselCallback({ sms_id: ["a", "b"], status: "DELIVERED" })).toBeNull()
  })

  it("caps a runaway status string", () => {
    const out = parseArkeselCallback({ sms_id: "x", status: "A".repeat(200) })
    expect(out?.status.length).toBe(40)
  })
})

describe("tokenMatches", () => {
  it("is true only for the exact configured secret", () => {
    expect(tokenMatches("sekret", "sekret")).toBe(true)
    expect(tokenMatches("sekret", "sekreT")).toBe(false)
    expect(tokenMatches("sekre", "sekret")).toBe(false)
  })

  it("is false when no secret is configured, even for an empty token", () => {
    expect(tokenMatches("", undefined)).toBe(false)
    expect(tokenMatches("", "")).toBe(false)
  })
})
