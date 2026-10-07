import {
  CHECKOUT_CLASS_KEY,
  readCheckoutDelivery,
  recordCheckoutClass,
} from "../checkout-class"
import type { QuotePlan } from "../quote-plan"

const quotePlan = (deliveryClass: Extract<QuotePlan, { kind: "quote" }>["deliveryClass"]): QuotePlan => ({
  kind: "quote",
  payload: { items: [], route_points: [], requirements: { taxi_class: deliveryClass.taxi_class } },
  markupPercent: 10,
  fee: 30,
  cacheKey: "k",
  totalGrams: 2400,
  deliveryClass,
})

describe("recordCheckoutClass", () => {
  it("records courier when Yango priced a courier", () => {
    expect(recordCheckoutClass(quotePlan({ taxi_class: "courier" }), true)).toEqual({
      delivery_class: "courier",
      vehicle_type: null,
      basis: "quote",
    })
  })

  it("records cargo as Extra Small, whatever ladder size was picked: the quote priced XS", () => {
    for (const cargo_type of ["van", "lcv_m"] as const) {
      expect(recordCheckoutClass(quotePlan({ taxi_class: "cargo", cargo_type }), true)).toEqual({
        delivery_class: "cargo",
        vehicle_type: "van_xs",
        basis: "quote",
      })
    }
  })

  it("a quotable plan that was not live-priced charged the flat fee", () => {
    expect(recordCheckoutClass(quotePlan({ taxi_class: "courier" }), false)).toEqual({
      delivery_class: null,
      vehicle_type: null,
      basis: "fallback",
    })
  })

  it("a fallback plan records no class", () => {
    expect(recordCheckoutClass({ kind: "fallback", reason: "no_pin", fee: 30 }, true)).toEqual({
      delivery_class: null,
      vehicle_type: null,
      basis: "fallback",
    })
  })
})

describe("readCheckoutDelivery", () => {
  it("reads the record and the fee charged off the Yango method", () => {
    expect(
      readCheckoutDelivery([
        {
          amount: 59.4,
          data: { [CHECKOUT_CLASS_KEY]: { delivery_class: "courier", vehicle_type: null, basis: "quote" } },
        },
      ])
    ).toEqual({ delivery_class: "courier", vehicle_type: null, basis: "quote", amount: 59.4 })
  })

  it("is null for orders placed before the class was recorded", () => {
    expect(readCheckoutDelivery([{ amount: 59.4, data: {} }])).toBeNull()
    expect(readCheckoutDelivery([{ amount: 59.4, data: null }])).toBeNull()
    expect(readCheckoutDelivery([])).toBeNull()
    expect(readCheckoutDelivery(null)).toBeNull()
  })

  it("ignores a malformed record rather than showing a wrong hint", () => {
    const bad = (rec: unknown) => readCheckoutDelivery([{ amount: 10, data: { [CHECKOUT_CLASS_KEY]: rec } }])
    expect(bad({ delivery_class: "express", vehicle_type: null, basis: "quote" })).toBeNull()
    expect(bad({ delivery_class: "cargo", vehicle_type: "lcv_m", basis: "quote" })).toBeNull()
    expect(bad({ delivery_class: "courier", vehicle_type: null, basis: "maybe" })).toBeNull()
    expect(bad("courier")).toBeNull()
  })

  it("keeps a fallback record (the hint then says there is no type to match)", () => {
    expect(
      readCheckoutDelivery([
        { amount: 30, data: { [CHECKOUT_CLASS_KEY]: { delivery_class: null, vehicle_type: null, basis: "fallback" } } },
      ])
    ).toEqual({ delivery_class: null, vehicle_type: null, basis: "fallback", amount: 30 })
  })
})
