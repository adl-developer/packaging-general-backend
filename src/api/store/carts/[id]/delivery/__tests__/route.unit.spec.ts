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
const pickupOpt = {
  id: "so_pickup",
  name: "Store Pickup",
  price_type: "flat",
  type: { code: "pickup" },
}

const warehouse = {
  address: "12 Spintex Rd",
  city: "Accra",
  phone: "0302000000",
  pickup_phone: "0244000000",
  pickup_instructions: "Gate 2",
  lat: 5.63,
  lng: -0.13,
}

/** Remote-query mock: the cart's existing metadata, the store's Business
 *  Location, and the store-wide shipping options (for the pickup ids). */
const graph = jest.fn()
function setStore(
  opts: {
    location?: unknown
    options?: unknown[]
    /** `store.metadata.delivery_area`; absent = never saved (ON). */
    area?: unknown
    /** The address already on the cart. */
    cartAddress?: unknown
    /** `store.metadata.fulfillment_methods`; absent = never saved (both ON). */
    methods?: unknown
  } = {}
) {
  graph.mockImplementation(async ({ entity }: { entity: string }) => {
    if (entity === "cart") {
      return {
        data: [
          {
            id: "cart_1",
            metadata: { company_name: "Acme" },
            shipping_address: opts.cartAddress ?? null,
          },
        ],
      }
    }
    if (entity === "store") {
      return {
        data: [
          {
            id: "store_1",
            metadata: {
              business_location: opts.location === undefined ? warehouse : opts.location,
              ...(opts.area === undefined ? {} : { delivery_area: opts.area }),
              ...(opts.methods === undefined ? {} : { fulfillment_methods: opts.methods }),
            },
          },
        ],
      }
    }
    if (entity === "shipping_option") {
      return { data: opts.options ?? [pickupOpt, flat, yango] }
    }
    return { data: [] }
  })
}

function makeReq(body: Record<string, unknown>) {
  return {
    params: { id: "cart_1" },
    scope: { resolve: jest.fn(() => ({ graph })) },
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

/** Osu, Accra — inside the delivery area. */
const ACCRA_PIN = { lat: 5.556, lng: -0.182 }
/** Kumasi — outside it. */
const KUMASI_PIN = { lat: 6.6885, lng: -1.6244 }

function addressAt(pin: { lat: number; lng: number } | null) {
  return {
    first_name: "Ama",
    address_1: "1 Probe St",
    city: "Accra",
    country_code: "gh",
    metadata: { instructions: "Blue gate", ...(pin ?? {}) },
  }
}

const body = {
  email: "ama@example.com",
  shipping_address: addressAt(ACCRA_PIN),
  billing_address: addressAt(ACCRA_PIN),
}

beforeEach(() => {
  jest.clearAllMocks()
  run.update.mockResolvedValue({})
  run.attach.mockResolvedValue({})
  run.list.mockResolvedValue({ result: [flat, yango] })
  setStore()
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
      delivery: { method: "delivery", option_id: "so_yango", name: "Yango Delivery", price_type: "calculated", amount: 43.2, fell_back: false },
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
      delivery: { method: "delivery", option_id: "so_flat", name: "Standard Delivery", price_type: "flat", amount: 30, fell_back: true },
    })
  })

  it("keeps free Yango delivery when Settings set the fallback fee to 0 (prod 2026-10-28)", async () => {
    const yangoFree = {
      ...yango,
      data: { id: "yango-scheduled", pg_quote: { enabled: false, fallback_fee: 0, markup_percent: 15 } },
    }
    run.list.mockResolvedValue({ result: [flat, yangoFree] })
    refetchCart.mockResolvedValue({
      id: "cart_1",
      shipping_methods: [{ shipping_option_id: "so_yango", amount: 0, name: "Yango Delivery" }],
    })
    const res = makeRes()

    await POST(makeReq(body), res as never)

    expect(run.attach).toHaveBeenCalledTimes(1)
    expect(res.json).toHaveBeenCalledWith({
      cart: expect.objectContaining({ id: "cart_1" }),
      delivery: { method: "delivery", option_id: "so_yango", name: "Yango Delivery", price_type: "calculated", amount: 0, fell_back: false },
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

  it("keeps the contact step's cart metadata and records the choice", async () => {
    refetchCart.mockResolvedValue({
      id: "cart_1",
      shipping_methods: [{ shipping_option_id: "so_yango", amount: 43.2, name: "Yango Delivery" }],
    })
    await POST(makeReq(body), makeRes() as never)
    expect(run.update.mock.calls[0][0].input.metadata).toEqual({
      company_name: "Acme",
      fulfillment_method: "delivery",
    })
  })
})

describe("POST /store/carts/:id/delivery — pickup", () => {
  const pickupBody = {
    method: "pickup",
    email: "ama@example.com",
    // A client-supplied street must be ignored for pickup.
    shipping_address: { first_name: "Ama", last_name: "Mensah", phone: "0551234567", address_1: "Fake St 9" },
  }

  it("attaches the pickup option at the pickup point, with the collector's name and phone", async () => {
    run.list.mockResolvedValue({ result: [pickupOpt, flat, yango] })
    refetchCart.mockResolvedValue({
      id: "cart_1",
      shipping_methods: [{ shipping_option_id: "so_pickup", amount: 0, name: "Store Pickup" }],
    })
    const res = makeRes()

    await POST(makeReq(pickupBody), res as never)

    const input = run.update.mock.calls[0][0].input
    expect(input.method).toBeUndefined()
    expect(input.shipping_address).toMatchObject({
      first_name: "Ama",
      last_name: "Mensah",
      phone: "0551234567",
      address_1: "12 Spintex Rd",
      city: "Accra",
      country_code: "gh",
      metadata: { pickup: true, lat: 5.63, lng: -0.13 },
    })
    expect(input.billing_address).toEqual(input.shipping_address)
    expect(input.metadata).toEqual({ company_name: "Acme", fulfillment_method: "pickup" })
    expect(run.attach).toHaveBeenCalledTimes(1)
    expect(run.attach.mock.calls[0][0].input.options).toEqual([{ id: "so_pickup" }])
    expect(res.json).toHaveBeenCalledWith({
      cart: expect.objectContaining({ id: "cart_1" }),
      delivery: { method: "pickup", option_id: "so_pickup", name: "Store Pickup", price_type: "flat", amount: 0, fell_back: false },
    })
  })

  it("refuses pickup with 409 BEFORE touching the cart when no phone is configured", async () => {
    setStore({ location: { ...warehouse, phone: null, pickup_phone: null } })
    const res = makeRes()

    await POST(makeReq(pickupBody), res as never)

    expect(res.status).toHaveBeenCalledWith(409)
    expect(run.update).not.toHaveBeenCalled()
    expect(run.attach).not.toHaveBeenCalled()
  })

  it("refuses pickup with 409 BEFORE touching the cart when the store has no pickup option", async () => {
    setStore({ options: [flat, yango] })
    const res = makeRes()

    await POST(makeReq(pickupBody), res as never)

    expect(res.status).toHaveBeenCalledWith(409)
    expect(run.update).not.toHaveBeenCalled()
  })
})

describe("POST /store/carts/:id/delivery — pickup / delivery switches", () => {
  const pickupBody = {
    method: "pickup",
    email: "ama@example.com",
    shipping_address: { first_name: "Ama", last_name: "Mensah", phone: "0551234567" },
  }

  it("refuses delivery with 409 BEFORE touching the cart while delivery is off", async () => {
    setStore({ methods: { pickup: true, delivery: false } })
    const res = makeRes()
    await POST(makeReq(body), res as never)
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith({
      message: "Delivery is currently unavailable. Please choose pickup or contact us.",
      code: "delivery_off",
    })
    expect(run.update).not.toHaveBeenCalled()
    expect(run.attach).not.toHaveBeenCalled()
  })

  it("refuses pickup while pickup is off, and still allows delivery", async () => {
    setStore({ methods: { pickup: false, delivery: true } })
    const res = makeRes()
    await POST(makeReq(pickupBody), res as never)
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json.mock.calls[0][0].code).toBe("pickup_off")
    expect(run.update).not.toHaveBeenCalled()

    refetchCart.mockResolvedValue({
      id: "cart_1",
      shipping_methods: [{ shipping_option_id: "so_yango", amount: 43.2, name: "Yango Delivery" }],
    })
    const ok = makeRes()
    await POST(makeReq(body), ok as never)
    expect(ok.status).not.toHaveBeenCalled()
    expect(run.attach).toHaveBeenCalledTimes(1)
  })

  it("pauses checkout when both are off", async () => {
    setStore({ methods: { pickup: false, delivery: false } })
    for (const b of [body, pickupBody]) {
      const res = makeRes()
      await POST(makeReq(b), res as never)
      expect(res.status).toHaveBeenCalledWith(409)
      expect(res.json.mock.calls[0][0].code).toBe("checkout_paused")
    }
    expect(run.update).not.toHaveBeenCalled()
  })
})

describe("POST /store/carts/:id/delivery — Greater Accra only", () => {
  const yangoCart = {
    id: "cart_1",
    shipping_methods: [{ shipping_option_id: "so_yango", amount: 43.2, name: "Yango Delivery" }],
  }

  it("refuses a delivery pinned outside Greater Accra with 409, BEFORE touching the cart", async () => {
    const res = makeRes()
    await POST(
      makeReq({ ...body, shipping_address: addressAt(KUMASI_PIN), billing_address: addressAt(KUMASI_PIN) }),
      res as never
    )
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith({
      message:
        "Our delivery service area is restricted to Greater Accra Region at this time. For exceptions to be considered, kindly contact us.",
      code: "outside_delivery_area",
    })
    expect(run.update).not.toHaveBeenCalled()
    expect(run.attach).not.toHaveBeenCalled()
  })

  it("refuses a delivery with no pin", async () => {
    const res = makeRes()
    await POST(makeReq({ ...body, shipping_address: addressAt(null) }), res as never)
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json.mock.calls[0][0].code).toBe("delivery_pin_missing")
    expect(run.update).not.toHaveBeenCalled()
  })

  it("refuses an address given by id (no visible pin)", async () => {
    const res = makeRes()
    await POST(makeReq({ ...body, shipping_address: "addr_123" }), res as never)
    expect(res.status).toHaveBeenCalledWith(409)
    expect(run.update).not.toHaveBeenCalled()
  })

  it("checks the cart's saved address when the request sends none", async () => {
    setStore({ cartAddress: addressAt(KUMASI_PIN) })
    const res = makeRes()
    await POST(makeReq({ email: "ama@example.com" }), res as never)
    expect(res.status).toHaveBeenCalledWith(409)

    jest.clearAllMocks()
    run.update.mockResolvedValue({})
    run.attach.mockResolvedValue({})
    run.list.mockResolvedValue({ result: [flat, yango] })
    refetchCart.mockResolvedValue(yangoCart)
    setStore({ cartAddress: addressAt(ACCRA_PIN) })
    const ok = makeRes()
    await POST(makeReq({ email: "ama@example.com" }), ok as never)
    expect(ok.status).not.toHaveBeenCalled()
    expect(run.attach).toHaveBeenCalledTimes(1)
  })

  it("delivers anywhere once the switch is saved off", async () => {
    setStore({ area: { accra_only: false } })
    refetchCart.mockResolvedValue(yangoCart)
    const res = makeRes()
    await POST(
      makeReq({ ...body, shipping_address: addressAt(KUMASI_PIN), billing_address: addressAt(KUMASI_PIN) }),
      res as never
    )
    expect(res.status).not.toHaveBeenCalled()
    expect(run.attach).toHaveBeenCalledTimes(1)
  })

  it("never limits pickup: a collector's out-of-area address is irrelevant", async () => {
    setStore({ area: { accra_only: true } })
    run.list.mockResolvedValue({ result: [pickupOpt, flat, yango] })
    refetchCart.mockResolvedValue({
      id: "cart_1",
      shipping_methods: [{ shipping_option_id: "so_pickup", amount: 0, name: "Store Pickup" }],
    })
    const res = makeRes()
    await POST(
      makeReq({ method: "pickup", email: "ama@example.com", shipping_address: addressAt(KUMASI_PIN) }),
      res as never
    )
    expect(res.status).not.toHaveBeenCalled()
    expect(run.attach.mock.calls[0][0].input.options).toEqual([{ id: "so_pickup" }])
  })
})

describe("POST /store/carts/:id/delivery — delivery never falls back to pickup", () => {
  it("chooses Yango, not the free pickup option listed first", async () => {
    run.list.mockResolvedValue({ result: [pickupOpt, yango] })
    refetchCart.mockResolvedValue({
      id: "cart_1",
      shipping_methods: [{ shipping_option_id: "so_yango", amount: 43.2, name: "Yango Delivery" }],
    })
    await POST(makeReq(body), makeRes() as never)
    expect(run.attach.mock.calls[0][0].input.options).toEqual([{ id: "so_yango" }])
  })

  it("falls back to Standard Delivery — never Store Pickup — when Yango priced at zero", async () => {
    run.list.mockResolvedValue({ result: [pickupOpt, yango, flat] })
    refetchCart
      .mockResolvedValueOnce({
        id: "cart_1",
        shipping_methods: [{ shipping_option_id: "so_yango", amount: 0, name: "Yango Delivery" }],
      })
      .mockResolvedValueOnce({
        id: "cart_1",
        shipping_methods: [{ shipping_option_id: "so_flat", amount: 30, name: "Standard Delivery" }],
      })
    await POST(makeReq(body), makeRes() as never)
    expect(run.attach.mock.calls[1][0].input.options).toEqual([{ id: "so_flat" }])
  })

  it("leaves a zero-priced Yango attached rather than fall back to free pickup when no other flat option exists", async () => {
    run.list.mockResolvedValue({ result: [pickupOpt, yango] })
    refetchCart.mockResolvedValue({
      id: "cart_1",
      shipping_methods: [{ shipping_option_id: "so_yango", amount: 0, name: "Yango Delivery" }],
    })
    await POST(makeReq(body), makeRes() as never)
    expect(run.attach).toHaveBeenCalledTimes(1)
    expect(run.attach.mock.calls[0][0].input.options).toEqual([{ id: "so_yango" }])
  })
})
