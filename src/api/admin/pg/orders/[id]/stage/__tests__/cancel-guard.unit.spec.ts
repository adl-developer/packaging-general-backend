import {
  CANCEL_BLOCKED_CAPTURED,
  CANCEL_BLOCKED_UNREADABLE,
  checkOrderCancelAllowed,
} from "../cancel-guard"

/**
 * The guard's rule: a bare STAGE MOVE may never be the thing that decides what
 * happens to a paid order's money. It is no longer keyed off an env flag —
 * `PG_ENABLE_ORDER_REFUNDS` is gone now the three money-path defects are
 * fixed. The /cancel route gets past it by passing `refundSettled` to
 * `syncMedusaToStage`, which is a decision made at the call site, not here.
 */
describe("checkOrderCancelAllowed", () => {
  it("allows cancelling an order with no payment at all", () => {
    // The real regression risk: one order in this database has no payment.
    expect(
      checkOrderCancelAllowed({ capturedAmount: 0, refundedAmount: 0 })
    ).toEqual({ allowed: true })
  })

  it("blocks cancelling an order with a captured payment", () => {
    expect(
      checkOrderCancelAllowed({ capturedAmount: 120.5, refundedAmount: 0 })
    ).toEqual({ allowed: false, reason: CANCEL_BLOCKED_CAPTURED })
  })

  it("blocks while ANY captured money is still outstanding", () => {
    expect(
      checkOrderCancelAllowed({ capturedAmount: 120.5, refundedAmount: 100 })
    ).toEqual({ allowed: false, reason: CANCEL_BLOCKED_CAPTURED })
  })

  it("allows once the capture has been fully refunded elsewhere", () => {
    expect(
      checkOrderCancelAllowed({ capturedAmount: 120.5, refundedAmount: 120.5 })
    ).toEqual({ allowed: true })
  })

  it("treats sub-cent rounding noise as fully refunded, not outstanding", () => {
    expect(
      checkOrderCancelAllowed({ capturedAmount: 40.78, refundedAmount: 40.777 })
    ).toEqual({ allowed: true })
  })

  it("does not let a cent slip through the epsilon", () => {
    expect(
      checkOrderCancelAllowed({ capturedAmount: 40.78, refundedAmount: 40.77 })
    ).toEqual({ allowed: false, reason: CANCEL_BLOCKED_CAPTURED })
  })

  it.each([
    ["captured", { capturedAmount: Number.NaN, refundedAmount: 0 }],
    ["refunded", { capturedAmount: 10, refundedAmount: Number.NaN }],
    ["infinite captured", { capturedAmount: Infinity, refundedAmount: 0 }],
  ])("fails CLOSED when %s is unreadable", (_label, amounts) => {
    expect(checkOrderCancelAllowed(amounts)).toEqual({
      allowed: false,
      reason: CANCEL_BLOCKED_UNREADABLE,
    })
  })

  it("does not block a refund that somehow exceeds the capture", () => {
    // Over-refunded is a data problem for the /cancel route's planRefund to
    // report; there is no money left to move, so cancelling is not a refund.
    expect(
      checkOrderCancelAllowed({ capturedAmount: 10, refundedAmount: 25 })
    ).toEqual({ allowed: true })
  })

  it("never mentions the payment provider or another dashboard", () => {
    // The portal is the only admin surface the client sees — a refusal must
    // point at the Cancel Order dialog, not somewhere else.
    for (const message of [CANCEL_BLOCKED_CAPTURED, CANCEL_BLOCKED_UNREADABLE]) {
      expect(message).not.toMatch(/medusa/i)
    }
    expect(CANCEL_BLOCKED_CAPTURED).toMatch(/Cancel Order/)
  })
})
