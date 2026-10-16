import { CHECKOUT_PAUSED_MESSAGE } from "../../admin/pg/settings/fulfillment-methods"
import {
  ordersPausedGuardMiddlewares,
  rejectPaymentWhileOrdersPaused,
} from "../orders-paused-guard"

function run(graph: jest.Mock) {
  const req = { scope: { resolve: () => ({ graph }) } }
  const res = {
    statusCode: 200,
    body: undefined as any,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(b: unknown) {
      this.body = b
      return this
    },
  }
  const next = jest.fn()
  return rejectPaymentWhileOrdersPaused(req as any, res as any, next).then(() => ({ res, next }))
}

const store = (metadata: Record<string, unknown> | null) =>
  jest.fn(async () => ({ data: [{ id: "store_1", metadata }] }))

describe("rejectPaymentWhileOrdersPaused", () => {
  it("refuses a payment session while both methods are off", async () => {
    const { res, next } = await run(
      store({ fulfillment_methods: { pickup: false, delivery: false } })
    )
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(409)
    expect(res.body).toEqual({
      type: "not_allowed",
      code: "checkout_paused",
      message: CHECKOUT_PAUSED_MESSAGE,
    })
  })

  it("lets payments through while orders are open, even with one method off", async () => {
    for (const metadata of [null, { fulfillment_methods: { pickup: false, delivery: true } }]) {
      const { next, res } = await run(store(metadata))
      expect(next).toHaveBeenCalled()
      expect(res.statusCode).toBe(200)
    }
  })

  it("fails open when the store can't be read", async () => {
    const { next } = await run(jest.fn(async () => Promise.reject(new Error("db down"))))
    expect(next).toHaveBeenCalled()
  })

  it("guards the payment-session route", () => {
    expect(ordersPausedGuardMiddlewares).toEqual([
      expect.objectContaining({
        matcher: "/store/payment-collections/:id/payment-sessions",
        method: "POST",
      }),
    ])
  })
})
