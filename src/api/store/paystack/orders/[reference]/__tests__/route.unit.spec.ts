/**
 * GET /store/paystack/orders/:reference — the Paystack reference → order
 * lookup the storefront's callback uses before showing the pending screen.
 */
import { GET } from "../route"

/** A chainable stand-in for the knex query builder. */
function makePg(result: unknown) {
  const qb: Record<string, jest.Mock> = {}
  for (const m of ["select", "from", "join", "whereRaw", "whereNull"]) {
    qb[m] = jest.fn(() => qb)
  }
  qb.first = jest.fn().mockResolvedValue(result)
  return qb
}

function makeReq(reference: string, pg: unknown) {
  return {
    params: { reference },
    scope: { resolve: jest.fn(() => pg) },
  } as never
}

function makeRes() {
  return { json: jest.fn() }
}

describe("GET /store/paystack/orders/:reference", () => {
  it("returns the order the paid cart became", async () => {
    const pg = makePg({ order_id: "order_1" })
    const res = makeRes()

    await GET(makeReq("c1vtlm1q4v", pg), res as never)

    expect(pg.whereRaw).toHaveBeenCalledWith("ps.data->>'paystackTxRef' = ?", ["c1vtlm1q4v"])
    expect(pg.join).toHaveBeenCalledWith({ oc: "order_cart" }, "oc.cart_id", "cpc.cart_id")
    expect(res.json).toHaveBeenCalledWith({ order_id: "order_1" })
  })

  it("returns null when the payment has not become an order", async () => {
    const pg = makePg(undefined)
    const res = makeRes()

    await GET(makeReq("unknown", pg), res as never)

    expect(res.json).toHaveBeenCalledWith({ order_id: null })
  })

  it("does not query for a blank or oversized reference", async () => {
    const pg = makePg({ order_id: "order_1" })
    const res = makeRes()

    await GET(makeReq("  ", pg), res as never)
    await GET(makeReq("x".repeat(201), pg), res as never)

    expect(pg.select).not.toHaveBeenCalled()
    expect(res.json).toHaveBeenNthCalledWith(1, { order_id: null })
    expect(res.json).toHaveBeenNthCalledWith(2, { order_id: null })
  })
})
