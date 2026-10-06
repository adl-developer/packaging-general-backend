/**
 * GET /store/carts/:id/order — the cart → order lookup the storefront's
 * Paystack callback uses when the webhook completed the cart first.
 */
import { GET } from "../route"

function makeReq(graph: jest.Mock) {
  return {
    params: { id: "cart_1" },
    scope: { resolve: jest.fn(() => ({ graph })) },
  } as never
}

function makeRes() {
  const res: { status: jest.Mock; json: jest.Mock } = { status: jest.fn(), json: jest.fn() }
  res.status.mockReturnValue(res)
  return res
}

describe("GET /store/carts/:id/order", () => {
  it("returns the order the cart became, via the order_cart link", async () => {
    const graph = jest.fn().mockResolvedValue({ data: [{ order_id: "order_1" }] })
    const res = makeRes()

    await GET(makeReq(graph), res as never)

    expect(graph).toHaveBeenCalledWith({
      entity: "order_cart",
      fields: ["order_id"],
      filters: { cart_id: "cart_1" },
    })
    expect(res.json).toHaveBeenCalledWith({ order_id: "order_1" })
  })

  it("returns null when the cart has not become an order", async () => {
    const graph = jest.fn().mockResolvedValue({ data: [] })
    const res = makeRes()

    await GET(makeReq(graph), res as never)

    expect(res.json).toHaveBeenCalledWith({ order_id: null })
  })
})
