import {
  MESSAGE_MAX_LENGTH,
  isIsoDate,
  normalizeOrderAcceptance,
  planOrderAcceptance,
  readOrderAcceptance,
  validateOrderAcceptance,
} from "../order-acceptance"

const NOW = new Date("2026-10-16T09:00:00Z")

describe("isIsoDate", () => {
  it("accepts real calendar dates only", () => {
    expect(isIsoDate("2026-10-19")).toBe(true)
    expect(isIsoDate("2028-02-29")).toBe(true)
    expect(isIsoDate("2026-02-30")).toBe(false)
    expect(isIsoDate("19/10/2026")).toBe(false)
    expect(isIsoDate("2026-10-19T00:00:00Z")).toBe(false)
  })
})

describe("readOrderAcceptance", () => {
  it("is open with no message or date on a store that never saved anything", () => {
    expect(readOrderAcceptance(null)).toEqual({ open: true, message: "", reopen_date: null })
  })

  it("reads paused when BOTH pickup and delivery are off, however they got there", () => {
    const meta = { fulfillment_methods: { pickup: false, delivery: false } }
    expect(readOrderAcceptance(meta).open).toBe(false)
  })

  it("stays open while either method is on", () => {
    expect(
      readOrderAcceptance({ fulfillment_methods: { pickup: false, delivery: true } }).open
    ).toBe(true)
    expect(
      readOrderAcceptance({ fulfillment_methods: { pickup: true, delivery: false } }).open
    ).toBe(true)
  })

  it("reads the saved message and date, dropping malformed ones", () => {
    expect(
      readOrderAcceptance({
        order_acceptance: { message: "  Back Monday  ", reopen_date: "2026-10-19" },
      })
    ).toEqual({ open: true, message: "Back Monday", reopen_date: "2026-10-19" })
    expect(
      readOrderAcceptance({ order_acceptance: { message: 42, reopen_date: "soon" } })
    ).toEqual({ open: true, message: "", reopen_date: null })
    expect(readOrderAcceptance({ order_acceptance: "paused" }).message).toBe("")
  })
})

describe("validateOrderAcceptance", () => {
  it("accepts a pause with message and future date, and a plain reopen", () => {
    expect(
      validateOrderAcceptance(
        { open: false, message: "Restocking", reopen_date: "2026-10-19" },
        NOW
      )
    ).toEqual([])
    expect(validateOrderAcceptance({ open: true }, NOW)).toEqual([])
    expect(validateOrderAcceptance({ open: false, message: "", reopen_date: "" }, NOW)).toEqual([])
    expect(validateOrderAcceptance({ open: false, reopen_date: "2026-10-16" }, NOW)).toEqual([])
  })

  it("refuses a missing or non-boolean switch", () => {
    expect(validateOrderAcceptance(null, NOW)[0].field).toBe("config")
    expect(validateOrderAcceptance({ open: "no" }, NOW)[0].field).toBe("open")
  })

  it("refuses a message that isn't text or is too long", () => {
    expect(validateOrderAcceptance({ open: false, message: 5 }, NOW)[0].field).toBe("message")
    expect(
      validateOrderAcceptance(
        { open: false, message: "x".repeat(MESSAGE_MAX_LENGTH + 1) },
        NOW
      )[0].field
    ).toBe("message")
  })

  it("refuses an invalid date, and a past date when pausing", () => {
    expect(
      validateOrderAcceptance({ open: false, reopen_date: "2026-13-01" }, NOW)[0].field
    ).toBe("reopen_date")
    expect(
      validateOrderAcceptance({ open: false, reopen_date: "2026-10-15" }, NOW)[0].message
    ).toBe("The reopen date can't be in the past.")
    // Reopening clears the date anyway, so a stale one in the form is fine.
    expect(validateOrderAcceptance({ open: true, reopen_date: "2026-10-15" }, NOW)).toEqual([])
  })
})

describe("normalizeOrderAcceptance", () => {
  it("trims the message and turns an empty date into null", () => {
    expect(
      normalizeOrderAcceptance({ open: false, message: "  hi  ", reopen_date: "" })
    ).toEqual({ open: false, message: "hi", reopen_date: null })
    expect(normalizeOrderAcceptance({ open: true })).toEqual({
      open: true,
      message: "",
      reopen_date: null,
    })
  })
})

describe("planOrderAcceptance", () => {
  const both = { pickup: true, delivery: true }
  const none = { pickup: false, delivery: false }

  it("pausing switches both methods off and keeps message + date", () => {
    expect(
      planOrderAcceptance(both, { open: false, message: "Back soon", reopen_date: "2026-10-19" })
    ).toEqual({
      methods: none,
      stored: { message: "Back soon", reopen_date: "2026-10-19" },
    })
  })

  it("reopening a paused store switches both back on and clears the date", () => {
    expect(
      planOrderAcceptance(none, { open: true, message: "Back soon", reopen_date: "2026-10-19" })
    ).toEqual({ methods: both, stored: { message: "Back soon", reopen_date: null } })
  })

  it("keeping an open store open leaves a single switched-off method alone", () => {
    const pickupOnly = { pickup: true, delivery: false }
    expect(
      planOrderAcceptance(pickupOnly, { open: true, message: "", reopen_date: null }).methods
    ).toEqual(pickupOnly)
  })
})
