import {
  bookingBlocker,
  bookingDestination,
  bookingItems,
  buildClaimPayload,
  buildQuotePayload,
  buildRequirements,
  claimPrice,
  manifestLines,
  yangoPhone,
} from "../yango-booking"

const WAREHOUSE = {
  address: "14 Ring Road East",
  city: "Accra",
  phone: "+233200000000",
  lat: 5.5712,
  lng: -0.1812,
}

const DETAILS = {
  delivery_class: "courier",
  vehicle_type: null,
  loaders: null,
  pickup_date: "2026-08-20",
  pickup_time: "09:30",
  driver_note: "Call on arrival",
}

describe("bookingDestination", () => {
  it("reads the checkout map pin from address metadata", () => {
    const dest = bookingDestination({
      shipping_address: {
        first_name: "Ama",
        last_name: "Mensah",
        phone: "+233551234567",
        address_1: "12 Test Road",
        city: "Accra",
        metadata: { lat: 5.60371, lng: -0.18701 },
      },
    })
    expect(dest).toEqual({
      name: "Ama Mensah",
      phone: "+233551234567",
      address: "12 Test Road, Accra",
      // [lng, lat] — lon FIRST. Validated live: [lat, lon] → no_zone_id.
      coords: [-0.18701, 5.60371],
    })
  })

  it("returns null without a pin — Yango cannot geocode", () => {
    expect(
      bookingDestination({
        shipping_address: { address_1: "Somewhere", metadata: {} },
      })
    ).toBeNull()
    expect(bookingDestination({ shipping_address: null })).toBeNull()
  })
})

describe("buildRequirements", () => {
  it("sends cargo_type and loaders ONLY for the cargo class", () => {
    expect(
      buildRequirements({ ...DETAILS, vehicle_type: "van", loaders: 1 })
    ).toEqual({ taxi_class: "courier" })
    expect(
      buildRequirements({
        ...DETAILS,
        delivery_class: "cargo",
        vehicle_type: "lcv_m",
        loaders: 1,
      })
    ).toEqual({ taxi_class: "cargo", cargo_type: "lcv_m", cargo_loaders: 1 })
  })

  // Accra's XS tariff has no API enum value (every XS spelling → 400 parse
  // error) and `van` → 409 no offer. With NO cargo_type Yango prices and
  // books XS (live claim 2026-10-07: matched lcv_xs_global, same as the
  // portal), so our `van_xs` sends none.
  it("sends our van_xs WITHOUT a cargo_type (Yango books XS)", () => {
    expect(
      buildRequirements({
        ...DETAILS,
        delivery_class: "cargo",
        vehicle_type: "van_xs",
      })
    ).toEqual({ taxi_class: "cargo" })
    expect(
      buildRequirements({
        ...DETAILS,
        delivery_class: "cargo",
        vehicle_type: "van_xs",
        loaders: 1,
      })
    ).toEqual({ taxi_class: "cargo", cargo_loaders: 1 })
  })

  it("omits zero loaders even for cargo", () => {
    expect(
      buildRequirements({
        ...DETAILS,
        delivery_class: "cargo",
        vehicle_type: "van",
        loaders: 0,
      })
    ).toEqual({ taxi_class: "cargo", cargo_type: "van" })
  })
})

describe("buildQuotePayload", () => {
  it("builds the FLAT validated shape with warehouse first", () => {
    const dest = {
      name: "Ama",
      phone: "+233551234567",
      address: "12 Test Road, Accra",
      coords: [-0.18701, 5.60371] as [number, number],
    }
    const q = buildQuotePayload(WAREHOUSE, dest, DETAILS, [
      { title: "Pizza Box", quantity: 3, unit_price: 5.5, weight_grams: 500 },
    ])
    expect(q.route_points).toEqual([
      {
        id: 1,
        coordinates: [-0.1812, 5.5712],
        fullname: "14 Ring Road East, Accra",
      },
      { id: 2, coordinates: [-0.18701, 5.60371], fullname: "12 Test Road, Accra" },
    ])
    expect(q.items).toEqual([{ quantity: 3, weight: 0.5 }])
    expect(q.due).toBe("2026-08-20T09:30:00Z")
    // The flat shape has NO nested address/contact — that is the claims
    // shape, and sending it here 400s (validated live 2026-08-19).
    expect(JSON.stringify(q)).not.toContain("contact")
  })

  // The quote used to send ONE item of `order.items.length` × 0.5 kg — a
  // 200-carton order quoted as two half-kilo parcels. It now mirrors the
  // checkout planner: one entry per goods line, real unit weight in kg.
  it("quotes one entry per line with the catalogue's unit weight, 0.5 kg only when unweighed", () => {
    const dest = {
      name: "Ama",
      phone: "+233551234567",
      address: "12 Test Road, Accra",
      coords: [-0.18701, 5.60371] as [number, number],
    }
    const q = buildQuotePayload(WAREHOUSE, dest, DETAILS, [
      { title: "RSC Carton", quantity: 200, unit_price: 4, weight_grams: 1200 },
      { title: "Legacy Box", quantity: 4, unit_price: 2, weight_grams: null },
    ])
    expect(q.items).toEqual([
      { quantity: 200, weight: 1.2 },
      { quantity: 4, weight: 0.5 },
    ])
  })

  it("still sends a single nominal parcel for an order with no goods lines", () => {
    const dest = {
      name: "Ama",
      phone: "+233551234567",
      address: "12 Test Road, Accra",
      coords: [-0.18701, 5.60371] as [number, number],
    }
    expect(buildQuotePayload(WAREHOUSE, dest, DETAILS, []).items).toEqual([
      { quantity: 1, weight: 0.5 },
    ])
  })
})

describe("manifestLines / bookingItems — real weights (2026-09-18)", () => {
  it("reads the unit weight from the variant, then the product, else null", () => {
    const lines = manifestLines([
      { title: "A", detail: { quantity: 2 }, unit_price: 1, variant: { weight: 800 } },
      { title: "B", detail: { quantity: 1 }, unit_price: 1, variant: { weight: null }, product: { weight: 300 } },
      { title: "C", detail: { quantity: 1 }, unit_price: 1, variant: null, product: null },
      { title: "D", detail: { quantity: 1 }, unit_price: 1, variant: { weight: 0 } },
    ])
    expect(lines.map((l) => l.weight_grams)).toEqual([800, 300, null, null])
  })

  it("books each line at its real unit weight in kg, 0.5 kg only when unweighed", () => {
    const items = bookingItems([
      { title: "RSC Carton", quantity: 200, unit_price: 4, weight_grams: 1200 },
      { title: "Legacy Box", quantity: 4, unit_price: 2, weight_grams: null },
    ])
    expect(items.map((i) => i.weight)).toEqual([1.2, 0.5])
    expect(items.map((i) => i.quantity)).toEqual([200, 4])
  })
})

describe("buildClaimPayload", () => {
  const dest = {
    name: "Ama Mensah",
    phone: "+233551234567",
    address: "12 Test Road, Accra",
    coords: [-0.18701, 5.60371] as [number, number],
  }

  it("builds the nested quickstart shape with contacts and due", () => {
    const c = buildClaimPayload(
      WAREHOUSE,
      dest,
      DETAILS,
      bookingItems([{ title: "Pizza Box", quantity: 30, unit_price: 5.5, weight_grams: 120 }]),
      { id: "order_1", display: "PG-2026-002" }
    )
    expect(c.route_points).toHaveLength(2)
    expect(c.route_points[0].type).toBe("source")
    expect(c.route_points[0].contact.phone).toBe("+233200000000")
    expect(c.route_points[1].type).toBe("destination")
    expect(c.route_points[1].external_order_id).toBe("PG-2026-002")
    expect(c.route_points[1].address.comment).toBe("Call on arrival")
    expect(c.due).toBe("2026-08-20T09:30:00Z")
    expect(c.referral_source).toBe("order_1")
    expect(c.items[0]).toMatchObject({
      title: "Pizza Box",
      quantity: 30,
      cost_value: "6",
      cost_currency: "GHS",
      pickup_point: 1,
      dropoff_point: 2,
    })
  })

  // The claims/create reference REQUIRES Yango's own spelling `droppof_point`;
  // our `dropoff_point` was accepted live, so both are sent (2026-10-01).
  it("names the drop-off stop in both spellings on every item", () => {
    for (const lines of [[], [{ title: "Box", quantity: 2, unit_price: 5, weight_grams: 300 }]]) {
      for (const item of bookingItems(lines)) {
        expect(item).toMatchObject({ pickup_point: 1, dropoff_point: 2, droppof_point: 2 })
      }
    }
  })

  // Doc audit 2026-09-30 (claims/create reference): email is "mandatory for
  // source and return points"; Yango builds the return point from the source.
  it("gives the pickup contact our public email; the customer gets none", () => {
    const c = buildClaimPayload(WAREHOUSE, dest, DETAILS, bookingItems([]), { id: "o", display: "PG-1" })
    expect(c.route_points[0].contact.email).toBe("hello@packaginggeneral.com")
    expect(c.route_points[1].contact).not.toHaveProperty("email")
  })

  // Every claim carried "The \"Courier Pro\" option is not available" while
  // the field was unset; the reference scopes it to Express and Courier.
  it("asks for no Pro courier on courier and express, never on cargo", () => {
    const ref = { id: "o", display: "PG-1" }
    for (const delivery_class of ["courier", "express"]) {
      const c = buildClaimPayload(WAREHOUSE, dest, { ...DETAILS, delivery_class }, bookingItems([]), ref)
      expect(c.client_requirements).toEqual({ taxi_class: delivery_class, pro_courier: false })
    }
    const cargo = buildClaimPayload(
      WAREHOUSE,
      dest,
      { ...DETAILS, delivery_class: "cargo", vehicle_type: "lcv_m" as const, loaders: 1 },
      bookingItems([]),
      ref
    )
    expect(cargo.client_requirements).toEqual({ taxi_class: "cargo", cargo_type: "lcv_m", cargo_loaders: 1 })
  })

  // Per-order switch (2026-09-30), default OFF (user): both stops book with
  // skip_confirmation like Yango's portal, unless the operator turned codes on.
  it("skips the codes at both stops by default", () => {
    const ref = { id: "o", display: "PG-1" }
    for (const details of [DETAILS, { ...DETAILS, confirmation_codes: false }, { ...DETAILS, confirmation_codes: null }]) {
      const c = buildClaimPayload(WAREHOUSE, dest, details, bookingItems([]), ref)
      expect(c.route_points.map((p) => [p.type, p.skip_confirmation])).toEqual([
        ["source", true],
        ["destination", true],
      ])
    }
  })

  it("asks for codes at both stops only when the order has them switched on", () => {
    const c = buildClaimPayload(
      WAREHOUSE,
      dest,
      { ...DETAILS, confirmation_codes: true },
      bookingItems([]),
      { id: "o", display: "PG-1" }
    )
    expect(c.route_points.map((p) => p.skip_confirmation)).toEqual([false, false])
  })
})

// First live booking (2026-09-03) was rejected on an EMPTY warehouse phone:
// Yango validates contact phones against [0-9 ()\-+]+.
describe("yangoPhone / bookingBlocker", () => {
  it("keeps only Yango's allowed characters", () => {
    expect(yangoPhone("+233 (0)55 123-4567")).toBe("+233 (0)55 123-4567")
    expect(yangoPhone("+233 55 123 4567 ext. 2")).toBe("+233 55 123 4567  2")
    expect(yangoPhone("call me")).toBeNull()
    expect(yangoPhone("")).toBeNull()
    expect(yangoPhone(null)).toBeNull()
  })

  const dest = {
    name: "Ama",
    phone: "+233551234567",
    address: "12 Test Road, Accra",
    coords: [-0.18701, 5.60371] as [number, number],
  }

  it("refuses to book without a pickup phone, naming where to fix it", () => {
    expect(bookingBlocker({ ...WAREHOUSE, phone: null }, dest)).toMatch(
      /Business Location/
    )
    expect(bookingBlocker(WAREHOUSE, dest)).toBeNull()
  })

  it("refuses when the customer phone is unusable", () => {
    expect(bookingBlocker(WAREHOUSE, { ...dest, phone: "" })).toMatch(
      /customer's phone/
    )
  })

  it("never sends an unsanitised phone in the claim", () => {
    const c = buildClaimPayload(
      { ...WAREHOUSE, phone: "+233 20 000 0000 (office)" },
      { ...dest, phone: "055-123-4567 pls" },
      DETAILS,
      bookingItems([]),
      { id: "o", display: "PG-1" }
    )
    expect(c.route_points[0].contact.phone).toBe("+233 20 000 0000 ()")
    expect(c.route_points[1].contact.phone).toBe("055-123-4567")
  })
})

describe("claimPrice", () => {
  it("prefers the offer, falls back to final_price", () => {
    expect(
      claimPrice({ pricing: { offer: { price: "45.20" }, currency: "GHS" } })
    ).toEqual({ price: "45.20", currency: "GHS" })
    expect(
      claimPrice({ pricing: { final_price: "50.00", currency: "GHS" } })
    ).toEqual({ price: "50.00", currency: "GHS" })
    expect(claimPrice({})).toEqual({ price: null, currency: null })
  })
})

describe("buildClaimPayload: status callback (2026-09-25)", () => {
  const dest = {
    name: "Ama Mensah",
    phone: "+233551234567",
    address: "12 Test Road, Accra",
    coords: [-0.18701, 5.60371] as [number, number],
  }
  const items = bookingItems([{ title: "Box", quantity: 1, unit_price: 5, weight_grams: 120 }])
  const ref = { id: "order_1", display: "PG-2026-002" }

  it("asks Yango to ping our webhook on every status change", () => {
    const c = buildClaimPayload(WAREHOUSE, dest, DETAILS, items, ref, "https://api.example.com/webhooks/yango/claim-status/abc?")
    expect(c.callback_properties).toEqual({
      callback_url: "https://api.example.com/webhooks/yango/claim-status/abc?",
    })
  })

  it("sends no callback when none is configured", () => {
    const c = buildClaimPayload(WAREHOUSE, dest, DETAILS, items, ref, null)
    expect(c).not.toHaveProperty("callback_properties")
    expect(buildClaimPayload(WAREHOUSE, dest, DETAILS, items, ref)).not.toHaveProperty("callback_properties")
  })
})
