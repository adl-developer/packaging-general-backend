import { partitionFulfillmentItems, silentFor } from "../fulfillment-items"

const goods = (id: string, qty: number, fulfilled = 0) => ({
  id,
  requires_shipping: true,
  detail: { quantity: qty, fulfilled_quantity: fulfilled },
})
const service = (id: string, qty = 1) => ({
  id,
  requires_shipping: false,
  detail: { quantity: qty, fulfilled_quantity: 0 },
})

describe("partitionFulfillmentItems — goods and service lines are fulfilled separately", () => {
  it("splits shippable goods from non-shippable service lines (the platform fee)", () => {
    const out = partitionFulfillmentItems([goods("item_carton", 50), service("item_fee")])
    expect(out).toEqual({
      goods: [{ id: "item_carton", quantity: 50 }],
      services: [{ id: "item_fee", quantity: 1 }],
    })
  })

  it("only counts the unfulfilled remainder and drops fully fulfilled lines", () => {
    const out = partitionFulfillmentItems([goods("a", 10, 4), goods("b", 3, 3), service("fee", 1)])
    expect(out.goods).toEqual([{ id: "a", quantity: 6 }])
    expect(out.services).toEqual([{ id: "fee", quantity: 1 }])
  })

  it("treats a line with no requires_shipping flag as goods (Medusa's default is true)", () => {
    const out = partitionFulfillmentItems([{ id: "x", detail: { quantity: 2, fulfilled_quantity: 0 } }])
    expect(out).toEqual({ goods: [{ id: "x", quantity: 2 }], services: [] })
  })

  it("returns two empty lists for no items", () => {
    expect(partitionFulfillmentItems([])).toEqual({ goods: [], services: [] })
    expect(partitionFulfillmentItems(undefined)).toEqual({ goods: [], services: [] })
  })
})

describe("silentFor — which fulfillment events reach the customer", () => {
  it("a service fulfillment is always silent, even when the stage itself notifies", () => {
    expect(silentFor({ requires_shipping: false }, false)).toBe(true)
  })

  it("a goods fulfillment notifies unless the caller asked for silence", () => {
    expect(silentFor({ requires_shipping: true }, false)).toBeUndefined()
    expect(silentFor({ requires_shipping: true }, true)).toBe(true)
  })

  it("an existing fulfillment with no flag is treated as goods", () => {
    expect(silentFor({}, false)).toBeUndefined()
  })
})
