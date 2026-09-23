import {
  addressLine,
  fulfillmentMethodOf,
  isPickupAvailable,
  isPickupOption,
  mapsUrl,
  partitionOptions,
  pickupPointFrom,
  pickupShippingAddress,
} from "../pickup"

const location = {
  address: "12 Spintex Rd",
  city: "Accra",
  phone: "0302000000",
  pickup_phone: "0244000000",
  pickup_instructions: "Gate 2, ask for Kofi",
  lat: 5.63,
  lng: -0.13,
}

describe("isPickupOption", () => {
  it("matches on the shipping-option type code", () => {
    expect(isPickupOption({ id: "a", type: { code: "pickup" } })).toBe(true)
    expect(isPickupOption({ id: "b", type: { code: "yango-scheduled" } })).toBe(false)
  })
  it("never matches on the name", () => {
    expect(isPickupOption({ id: "c", name: "Store Pickup" } as never)).toBe(false)
  })
  it("accepts the data marker as a second signal", () => {
    expect(isPickupOption({ id: "d", data: { pg_pickup: true } })).toBe(true)
  })
  it("is false for nothing", () => {
    expect(isPickupOption(null)).toBe(false)
  })
})

describe("partitionOptions", () => {
  it("pulls the pickup option out of the delivery candidates", () => {
    const pickup = { id: "p", type: { code: "pickup" } }
    const flat = { id: "f" }
    const calc = { id: "c" }
    expect(partitionOptions([pickup, flat, calc])).toEqual({
      pickup,
      delivery: [flat, calc],
    })
  })
  it("copes with no options", () => {
    expect(partitionOptions(undefined)).toEqual({ pickup: null, delivery: [] })
  })
})

describe("pickupPointFrom", () => {
  it("prefers the pickup phone over the courier phone", () => {
    expect(pickupPointFrom(location)).toEqual({
      address: "12 Spintex Rd",
      city: "Accra",
      lat: 5.63,
      lng: -0.13,
      phone: "0244000000",
      instructions: "Gate 2, ask for Kofi",
      maps_url: "https://maps.google.com/?q=5.63,-0.13",
      display: "12 Spintex Rd, Accra",
    })
  })
  it("falls back to the courier phone when no pickup phone is set", () => {
    expect(pickupPointFrom({ ...location, pickup_phone: "  " })?.phone).toBe("0302000000")
  })
  it("has no phone when neither is set", () => {
    expect(pickupPointFrom({ ...location, pickup_phone: null, phone: null })?.phone).toBeNull()
  })
  it("is null without a location or an address", () => {
    expect(pickupPointFrom(null)).toBeNull()
    expect(pickupPointFrom({ ...location, address: " " })).toBeNull()
  })
})

describe("isPickupAvailable", () => {
  const point = pickupPointFrom(location)
  it("needs a point, a phone and a pickup option", () => {
    expect(isPickupAvailable(point, true)).toBe(true)
    expect(isPickupAvailable(point, false)).toBe(false)
    expect(isPickupAvailable(null, true)).toBe(false)
    expect(isPickupAvailable({ ...point!, phone: null }, true)).toBe(false)
  })
})

describe("fulfillmentMethodOf", () => {
  const ids = new Set(["so_pickup"])
  it("is pickup when the charged method was the pickup option", () => {
    expect(fulfillmentMethodOf([{ shipping_option_id: "so_pickup" }], ids)).toBe("pickup")
  })
  it("is delivery for any other option", () => {
    expect(fulfillmentMethodOf([{ shipping_option_id: "so_yango" }], ids)).toBe("delivery")
  })
  it("ignores a tampered metadata hint when a real method is attached", () => {
    expect(fulfillmentMethodOf([{ shipping_option_id: "so_yango" }], ids, "pickup")).toBe("delivery")
  })
  it("uses the metadata hint only when no method carries an option id", () => {
    expect(fulfillmentMethodOf([{ shipping_option_id: null }], ids, "pickup")).toBe("pickup")
    expect(fulfillmentMethodOf(null, ids, "pickup")).toBe("pickup")
    expect(fulfillmentMethodOf(null, ids)).toBe("delivery")
  })
})

describe("pickupShippingAddress", () => {
  const point = pickupPointFrom(location)!
  it("puts the collector at the pickup point", () => {
    expect(
      pickupShippingAddress(point, {
        first_name: "Ama",
        last_name: "Mensah",
        phone: " 0551234567 ",
      })
    ).toEqual({
      first_name: "Ama",
      last_name: "Mensah",
      phone: "0551234567",
      company: undefined,
      address_1: "12 Spintex Rd",
      city: "Accra",
      country_code: "gh",
      metadata: { pickup: true, lat: 5.63, lng: -0.13 },
    })
  })
  it("splits a full name given as the first name", () => {
    const a = pickupShippingAddress(point, { first_name: "Ama K. Mensah" })
    expect([a.first_name, a.last_name]).toEqual(["Ama K.", "Mensah"])
  })
})

describe("mapsUrl", () => {
  it("is short enough for an SMS", () => {
    expect(mapsUrl(5.63, -0.13)).toBe("https://maps.google.com/?q=5.63,-0.13")
  })
})

describe("addressLine", () => {
  it("appends the city when the address doesn't name it", () => {
    expect(addressLine("12 Spintex Rd", "Accra")).toBe("12 Spintex Rd, Accra")
  })
  it("never repeats a city the address already ends with", () => {
    expect(
      addressLine("FON Packaging, Spintex Road, Accra, Ghana", "Accra")
    ).toBe("FON Packaging, Spintex Road, Accra, Ghana")
  })
  it("matches whole words only", () => {
    expect(addressLine("Accraville Plaza", "Accra")).toBe("Accraville Plaza, Accra")
  })
  it("copes with no city", () => {
    expect(addressLine("12 Spintex Rd", null)).toBe("12 Spintex Rd")
  })
})
