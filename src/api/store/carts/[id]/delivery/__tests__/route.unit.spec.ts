/**
 * Wiring test for POST /store/carts/:id/delivery — the one request that
 * replaces the storefront's update → list → calculate → attach sequence.
 * Workflows and the cart refetch are mocked at the module boundary; the
 * decision logic (`delivery-option.ts`) runs for real.
 */
const run = {
  update: jest.fn(),
  list: jest.fn(),
  attach: jest.fn(),
}

jest.mock("@medusajs/medusa/core-flows", () => ({
  updateCartWorkflow: () => ({ run: run.update }),
  listShippingOptionsForCartWorkflow: () => ({ run: run.list }),
  addShippingMethodToCartWorkflow: () => ({ run: run.attach }),
}))

const refetchCart = jest.fn()
jest.mock("@medusajs/medusa/api/store/carts/helpers", () => ({
  refetchCart: (...args: unknown[]) => refetchCart(...args),
}))

import { POST } from "../route"

const flat = { id: "so_flat", name: "Standard Delivery", price_type: "flat" }
const yango = { id: "so_yango", name: "Yango Delivery", price_type: "calculated" }

function makeReq(body: Record<string, unknown>) {
  return {
    params: { id: "cart_1" },
    scope: { resolve: jest.fn() },
    queryConfig: { fields: ["id", "shipping_methods.amount"] },
    validatedBody: body,
  } as never
}

function makeRes() {
  const res: { status: jest.Mock; json: jest.Mock } = {
    status: jest.fn(),
    json: jest.fn(),
  }
  res.status.mockReturnValue(res)
  return res
}

const body = {
  email: "ama@example.com",
  shipping_address: { first_name: "Ama", address_1: "1 Probe St", city: "Accra", country_code: "gh" },
  billing_address: { first_name: "Ama", address_1: "1 Probe St", city: "Accra", country_code: "gh" },
}

beforeEach(() => {
  jest.clearAllMocks()
  run.update.mockResolvedValue({})
  run.attach.mockResolvedValue({})
  run.list.mockResolvedValue({ result: [flat, yango] })
})

describe("POST /store/carts/:id/delivery", () => {
  it("updates the addresses, then attaches the calculated option, in one request", async () => {
    refetchCart.mockResolvedValue({
      id: "cart_1",
      shipping_methods: [{ shipping_option_id: "so_yango", amount: 43.2, name: "Yango Delivery" }],
    })
    const res = makeRes()

    await POST(makeReq(body), res as never)

    expect(run.update).toHaveBeenCalledTimes(1)
    expect(run.update.mock.calls[0][0].input).toMatchObject({ id: "cart_1", ...body })
    expect(run.list).toHaveBeenCalledTimes(1)
    expect(run.list.mock.calls[0][0].input).toMatchObject({ cart_id: "cart_1", is_return: false })
    expect(run.attach).toHaveBeenCalledTimes(1)
    expect(run.attach.mock.calls[0][0].input).toEqual({
      cart_id: "cart_1",
      options: [{ id: "so_yango" }],
    })
    // Order matters: addresses before the option list (rules depend on them).
    expect(run.update.mock.invocationCallOrder[0]).toBeLessThan(run.list.mock.invocationCallOrder[0])
    expect(run.list.mock.invocationCallOrder[0]).toBeLessThan(run.attach.mock.invocationCallOrder[0])

    expect(res.json).toHaveBeenCalledWith({
      cart: expect.objectContaining({ id: "cart_1" }),
      delivery: { option_id: "so_yango", name: "Yango Delivery", price_type: "calculated", amount: 43.2, fell_back: false },
    })
  })

  it("re-attaches the flat option when the calculated one was priced at zero", async () => {
    refetchCart
      .mockResolvedValueOnce({
        id: "cart_1",
        shipping_methods: [{ shipping_option_id: "so_yango", amount: 0, name: "Yango Delivery" }],
      })
      .mockResolvedValueOnce({
        id: "cart_1",
        shipping_methods: [{ shipping_option_id: "so_flat", amount: 30, name: "Standard Delivery" }],
      })
    const res = makeRes()

    await POST(makeReq(body), res as never)

    expect(run.attach).toHaveBeenCalledTimes(2)
    expect(run.attach.mock.calls[1][0].input).toEqual({ cart_id: "cart_1", options: [{ id: "so_flat" }] })
    expect(res.json).toHaveBeenCalledWith({
      cart: expect.objectContaining({ id: "cart_1" }),
      delivery: { option_id: "so_flat", name: "Standard Delivery", price_type: "flat", amount: 30, fell_back: true },
    })
  })

  it("answers 409 and attaches nothing when the cart has no delivery options", async () => {
    run.list.mockResolvedValue({ result: [] })
    const res = makeRes()

    await POST(makeReq(body), res as never)

    expect(run.update).toHaveBeenCalledTimes(1)
    expect(run.attach).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith({
      message: "No delivery options are available right now. Please contact support.",
    })
  })

  it("asks the refetch for the shipping-method fields even when the caller did not", async () => {
    refetchCart.mockResolvedValue({
      id: "cart_1",
      shipping_methods: [{ shipping_option_id: "so_yango", amount: 43.2, name: "Yango Delivery" }],
    })
    const req = makeReq(body)
    ;(req as { queryConfig: { fields: string[] } }).queryConfig = { fields: ["id"] }

    await POST(req, makeRes() as never)

    const [, , fields] = refetchCart.mock.calls[0]
    expect(fields).toEqual(
      expect.arrayContaining(["id", "shipping_methods.shipping_option_id", "shipping_methods.amount", "shipping_methods.name"]),
    )
  })
})
