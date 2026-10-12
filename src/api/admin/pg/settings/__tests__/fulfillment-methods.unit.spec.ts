import {
  CHECKOUT_PAUSED_MESSAGE,
  DELIVERY_OFF_MESSAGE,
  PICKUP_OFF_MESSAGE,
  fulfillmentRefusal,
  readFulfillmentMethods,
  validateFulfillmentMethods,
} from "../fulfillment-methods"

describe("readFulfillmentMethods", () => {
  it("defaults both ON for a store that never saved them", () => {
    expect(readFulfillmentMethods(null)).toEqual({ pickup: true, delivery: true })
    expect(readFulfillmentMethods({})).toEqual({ pickup: true, delivery: true })
  })

  it("reads saved switches, and malformed values as ON", () => {
    expect(
      readFulfillmentMethods({ fulfillment_methods: { pickup: false, delivery: "no" } })
    ).toEqual({ pickup: false, delivery: true })
    expect(readFulfillmentMethods({ fulfillment_methods: "off" })).toEqual({
      pickup: true,
      delivery: true,
    })
  })
})

describe("validateFulfillmentMethods", () => {
  it("accepts any pair of booleans, including both off", () => {
    expect(validateFulfillmentMethods({ pickup: false, delivery: false })).toEqual([])
    expect(validateFulfillmentMethods({ pickup: true, delivery: false })).toEqual([])
  })

  it("refuses missing or non-boolean fields", () => {
    expect(validateFulfillmentMethods(null)[0].field).toBe("config")
    expect(validateFulfillmentMethods({ delivery: true })[0].field).toBe("pickup")
    expect(validateFulfillmentMethods({ pickup: true, delivery: 1 })[0].field).toBe("delivery")
  })
})

describe("fulfillmentRefusal", () => {
  const on = { pickup: true, delivery: true }

  it("allows either method while both are on", () => {
    expect(fulfillmentRefusal(on, "pickup")).toBeNull()
    expect(fulfillmentRefusal(on, "delivery")).toBeNull()
  })

  it("refuses only the switched-off method", () => {
    expect(fulfillmentRefusal({ ...on, pickup: false }, "pickup")?.message).toBe(
      PICKUP_OFF_MESSAGE
    )
    expect(fulfillmentRefusal({ ...on, pickup: false }, "delivery")).toBeNull()
    expect(fulfillmentRefusal({ ...on, delivery: false }, "delivery")?.message).toBe(
      DELIVERY_OFF_MESSAGE
    )
    expect(fulfillmentRefusal({ ...on, delivery: false }, "pickup")).toBeNull()
  })

  it("pauses checkout when both are off", () => {
    const off = { pickup: false, delivery: false }
    expect(fulfillmentRefusal(off, "pickup")).toEqual({
      message: CHECKOUT_PAUSED_MESSAGE,
      code: "checkout_paused",
    })
    expect(fulfillmentRefusal(off, "delivery")?.code).toBe("checkout_paused")
  })
})
