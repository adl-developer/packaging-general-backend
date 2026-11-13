import {
  BELOW_MINIMUM_CODE,
  linesBelowMinimum,
  minimumQuantityGuardMiddlewares,
  productMoq,
  rejectPaymentBelowMinimum,
} from "../minimum-quantity-guard"

function run(graph: jest.Mock) {
  const req = { params: { id: "paycol_1" }, scope: { resolve: () => ({ graph }) } }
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
  return rejectPaymentBelowMinimum(req as any, res as any, next).then(() => ({ res, next }))
}

const line = (title: string, quantity: number, moq?: unknown, extra: Record<string, unknown> = {}) => ({
  product_title: title,
  quantity,
  metadata: null,
  product: { metadata: moq === undefined ? {} : { moq } },
  ...extra,
})

const collection = (items: unknown[]) =>
  jest.fn(async () => ({ data: [{ id: "paycol_1", cart: { items } }] }))

describe("productMoq", () => {
  it("reads whole minimums and treats anything else as 1", () => {
    expect(productMoq({ moq: 10 })).toBe(10)
    expect(productMoq({ moq: "50" })).toBe(50)
    for (const m of [undefined, null, 0, -3, "abc", NaN]) {
      expect(productMoq({ moq: m })).toBe(1)
    }
    expect(productMoq(null)).toBe(1)
  })
})

describe("linesBelowMinimum", () => {
  it("flags each line under its product's minimum (the reported 5 + 5 order)", () => {
    expect(linesBelowMinimum([line("Keeper", 5, 10), line("Mega Box", 5, 10)])).toEqual([
      { name: "Keeper", moq: 10, quantity: 5 },
      { name: "Mega Box", moq: 10, quantity: 5 },
    ])
  })

  it("passes lines at or above the minimum, and products without one", () => {
    expect(linesBelowMinimum([line("Keeper", 10, 10), line("Tape", 1)])).toEqual([])
  })

  it("never flags the platform fee or a service line", () => {
    expect(
      linesBelowMinimum([
        line("Platform fee", 1, 10, { metadata: { pg_platform_fee: true } }),
        line("Printing setup", 1, 10, { product: { metadata: { moq: 10, service: true } } }),
      ])
    ).toEqual([])
  })
})

describe("rejectPaymentBelowMinimum", () => {
  it("refuses a payment session while a line is below its minimum", async () => {
    const { res, next } = await run(collection([line("Keeper", 5, 10), line("Tape", 2)]))
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(409)
    expect(res.body).toEqual({
      type: "not_allowed",
      code: BELOW_MINIMUM_CODE,
      message: expect.stringContaining("Keeper (minimum 10 units)"),
    })
  })

  it("lets a cart at its minimums through", async () => {
    const { res, next } = await run(collection([line("Keeper", 10, 10)]))
    expect(next).toHaveBeenCalled()
    expect(res.statusCode).toBe(200)
  })

  it("fails open when the cart can't be read", async () => {
    const { next } = await run(jest.fn(async () => Promise.reject(new Error("db down"))))
    expect(next).toHaveBeenCalled()
  })

  it("guards the payment-session route", () => {
    expect(minimumQuantityGuardMiddlewares).toEqual([
      expect.objectContaining({
        matcher: "/store/payment-collections/:id/payment-sessions",
        method: "POST",
      }),
    ])
  })
})
