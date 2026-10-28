import {
  CLAIM_CONFLICT_MESSAGE,
  executeRefund,
  INSUFFICIENT_BALANCE_MESSAGE,
  type RefundOps,
} from "../execute-refund"

/**
 * The money-moving sequence shared by cancel and refund-only. Each case pins
 * the ORDER of side effects — that ordering is the safety property:
 * claim → intent row → Paystack → outcome row, and the claim is released
 * ONLY when no money moved.
 */
function ops() {
  const calls: string[] = []
  const orderOps: RefundOps & { calls: string[] } = {
    calls,
    claimCancellation: jest.fn(async () => {
      calls.push("claim")
      return { id: "ordcxl_1" }
    }),
    releaseCancellation: jest.fn(async () => {
      calls.push("release")
    }),
    createOrderActivities: jest.fn(async (a: { type: string }) => {
      calls.push(`activity:${a.type}`)
      return {}
    }),
  }
  return orderOps
}

const base = {
  orderId: "order_1",
  paymentId: "pay_1",
  mode: "full" as const,
  amount: 60,
  note: "wrong size",
  actor: { id: "usr_1", name: "Ama" },
  reference: "PSK-REF",
}

describe("executeRefund", () => {
  it("claims, records intent, refunds, records the outcome — and HOLDS the claim", async () => {
    const orderOps = ops()
    const runRefund = jest.fn(async () => ({}))

    const result = await executeRefund({ orderOps, runRefund }, base)

    expect(result).toEqual({ ok: true, claimId: "ordcxl_1", refunded: 60 })
    expect(orderOps.calls).toEqual([
      "claim",
      "activity:refund_initiated",
      "activity:refunded",
    ])
    expect(runRefund).toHaveBeenCalledWith({
      payment_id: "pay_1",
      amount: 60,
      created_by: "usr_1",
      note: "wrong size",
    })
    // The intent row names the transaction, so a crash mid-call is traceable.
    const intent = (orderOps.createOrderActivities as jest.Mock).mock.calls[0][0]
    expect(intent.detail).toContain("PSK-REF")
    expect(intent.detail).toContain("60.00")
  })

  it("answers 409 and touches nothing when the claim is refused (concurrent duplicate)", async () => {
    const orderOps = ops()
    ;(orderOps.claimCancellation as jest.Mock).mockResolvedValueOnce(null)
    const runRefund = jest.fn()

    const result = await executeRefund({ orderOps, runRefund }, base)

    expect(result).toEqual({ ok: false, status: 409, message: CLAIM_CONFLICT_MESSAGE })
    expect(runRefund).not.toHaveBeenCalled()
    expect(orderOps.createOrderActivities).not.toHaveBeenCalled()
  })

  it("holds the claim and moves no money when the plan says none moves", async () => {
    const orderOps = ops()
    const runRefund = jest.fn()

    const result = await executeRefund(
      { orderOps, runRefund },
      { ...base, mode: "none", amount: null }
    )

    expect(result).toEqual({ ok: true, claimId: "ordcxl_1", refunded: null })
    expect(runRefund).not.toHaveBeenCalled()
    expect(orderOps.calls).toEqual(["claim"])
  })

  it("releases the claim when there is no payment to refund", async () => {
    const orderOps = ops()
    const runRefund = jest.fn()

    const result = await executeRefund(
      { orderOps, runRefund },
      { ...base, paymentId: null }
    )

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(400)
    expect(runRefund).not.toHaveBeenCalled()
    expect(orderOps.calls).toEqual(["claim", "activity:refund_initiated", "release"])
  })

  // The retryable failure: Paystack refused, nothing moved.
  it("records refund_failed, releases the claim and surfaces the described error", async () => {
    const orderOps = ops()
    const runRefund = jest.fn(async () => {
      throw new Error("Insufficient balance")
    })

    const result = await executeRefund(
      {
        orderOps,
        runRefund,
        describeError: (e) => (e instanceof Error ? e.message : "?"),
      },
      base
    )

    expect(result).toEqual({ ok: false, status: 400, message: "Insufficient balance" })
    expect(orderOps.calls).toEqual([
      "claim",
      "activity:refund_initiated",
      "activity:refund_failed",
      "release",
    ])
    // The intent row is NEVER deleted — it is the trail a timed-out refund
    // is reconciled against.
    expect(orderOps.createOrderActivities).toHaveBeenCalledTimes(2)
  })

  // 2026-10-28, PG-ORD-P32FZH: Paystack pays refunds from the account
  // balance; at GH₵0.00 every attempt failed with only the generic message.
  it("says the account lacks funds when the Paystack balance is below the refund", async () => {
    const orderOps = ops()
    const runRefund = jest.fn(async () => {
      // Medusa's runner can rethrow a plain object, not an Error.
      throw { message: "Failed to refund payment" }
    })

    const result = await executeRefund(
      {
        orderOps,
        runRefund,
        describeError: () => "The refund could not be completed.",
        availableBalance: async () => 0,
      },
      base
    )

    expect(result).toEqual({
      ok: false,
      status: 400,
      message: INSUFFICIENT_BALANCE_MESSAGE,
    })
    expect(orderOps.calls).toEqual([
      "claim",
      "activity:refund_initiated",
      "activity:refund_failed",
      "release",
    ])
    const failed = (orderOps.createOrderActivities as jest.Mock).mock.calls[1][0]
    expect(failed.detail).toContain("0.00 available, 60.00 needed")
    expect(failed.detail).toContain("Failed to refund payment")
  })

  it("keeps the described error when the balance covers the refund or can't be read", async () => {
    for (const balance of [500, null]) {
      const orderOps = ops()
      const result = await executeRefund(
        {
          orderOps,
          runRefund: jest.fn(async () => {
            throw new Error("Transaction has been fully reversed")
          }),
          describeError: (e) => (e instanceof Error ? e.message : "?"),
          availableBalance: async () => balance,
        },
        base
      )
      expect(result).toEqual({
        ok: false,
        status: 400,
        message: "Transaction has been fully reversed",
      })
    }
  })

  it("never checks the balance when the refund succeeds", async () => {
    const availableBalance = jest.fn(async () => 0)
    const result = await executeRefund(
      { orderOps: ops(), runRefund: jest.fn(async () => ({})), availableBalance },
      base
    )
    expect(result.ok).toBe(true)
    expect(availableBalance).not.toHaveBeenCalled()
  })
})
