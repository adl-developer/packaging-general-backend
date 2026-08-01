import {
  CANCEL_BLOCKED_CAPTURED,
  CANCEL_BLOCKED_UNREADABLE,
  checkOrderCancelAllowed,
  orderRefundsEnabled,
} from "../cancel-guard"

describe("orderRefundsEnabled", () => {
  it("is on ONLY for the exact string 'true'", () => {
    expect(orderRefundsEnabled("true")).toBe(true)
  })

  it.each([undefined, "", "false", "TRUE", "True", "1", "yes", " true"])(
    "stays off for %p",
    (raw) => {
      expect(orderRefundsEnabled(raw as string | undefined)).toBe(false)
    }
  )
})

describe("checkOrderCancelAllowed — flag OFF (the parked state)", () => {
  const off = { refundsEnabled: false }

  it("allows cancelling an order with no payment at all", () => {
    // The real regression risk: one order in this database has no payment.
    expect(
      checkOrderCancelAllowed({
        ...off,
        capturedAmount: 0,
        refundedAmount: 0,
      })
    ).toEqual({ allowed: true })
  })

  it("blocks cancelling an order with a captured payment", () => {
    expect(
      checkOrderCancelAllowed({
        ...off,
        capturedAmount: 120.5,
        refundedAmount: 0,
      })
    ).toEqual({ allowed: false, reason: CANCEL_BLOCKED_CAPTURED })
  })

  it("blocks while ANY captured money is still outstanding", () => {
    expect(
      checkOrderCancelAllowed({
        ...off,
        capturedAmount: 120.5,
        refundedAmount: 100,
      })
    ).toEqual({ allowed: false, reason: CANCEL_BLOCKED_CAPTURED })
  })

  it("allows once the capture has been fully refunded elsewhere", () => {
    expect(
      checkOrderCancelAllowed({
        ...off,
        capturedAmount: 120.5,
        refundedAmount: 120.5,
      })
    ).toEqual({ allowed: true })
  })

  it("treats sub-cent rounding noise as fully refunded, not outstanding", () => {
    expect(
      checkOrderCancelAllowed({
        ...off,
        capturedAmount: 40.78,
        refundedAmount: 40.777,
      })
    ).toEqual({ allowed: true })
  })

  it("does not let a cent slip through the epsilon", () => {
    expect(
      checkOrderCancelAllowed({
        ...off,
        capturedAmount: 40.78,
        refundedAmount: 40.77,
      })
    ).toEqual({ allowed: false, reason: CANCEL_BLOCKED_CAPTURED })
  })

  it.each([
    ["captured", { capturedAmount: Number.NaN, refundedAmount: 0 }],
    ["refunded", { capturedAmount: 10, refundedAmount: Number.NaN }],
    ["infinite captured", { capturedAmount: Infinity, refundedAmount: 0 }],
  ])("fails CLOSED when %s is unreadable", (_label, amounts) => {
    expect(checkOrderCancelAllowed({ ...off, ...amounts })).toEqual({
      allowed: false,
      reason: CANCEL_BLOCKED_UNREADABLE,
    })
  })

  it("does not block a refund that somehow exceeds the capture", () => {
    // Over-refunded is a data problem for the /cancel route's planRefund to
    // report; there is no money left to move, so cancelling is not a refund.
    expect(
      checkOrderCancelAllowed({
        ...off,
        capturedAmount: 10,
        refundedAmount: 25,
      })
    ).toEqual({ allowed: true })
  })
})

describe("checkOrderCancelAllowed — flag ON (refunds un-parked)", () => {
  it("steps out of the way entirely, captured payment or not", () => {
    expect(
      checkOrderCancelAllowed({
        capturedAmount: 500,
        refundedAmount: 0,
        refundsEnabled: true,
      })
    ).toEqual({ allowed: true })
  })

  it("does not even inspect unreadable figures once enabled", () => {
    expect(
      checkOrderCancelAllowed({
        capturedAmount: Number.NaN,
        refundedAmount: Number.NaN,
        refundsEnabled: true,
      })
    ).toEqual({ allowed: true })
  })
})
