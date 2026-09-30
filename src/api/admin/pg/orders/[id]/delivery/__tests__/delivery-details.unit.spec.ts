import {
  deliveryBodySchema,
  deliveryDetailsSchema,
  describeDelivery,
  missingForSchedule,
  PICKUP_NOW,
  withNowPickup,
} from "../delivery-details"

describe("deliveryDetailsSchema", () => {
  it("accepts a full valid payload", () => {
    const parsed = deliveryDetailsSchema.safeParse({
      delivery_class: "cargo",
      vehicle_type: "lcv_m",
      loaders: 2,
      pickup_date: "2026-08-20",
      pickup_time: "14:30",
      delivery_time: "16:00",
      driver_note: "Call on arrival",
    })
    expect(parsed.success).toBe(true)
  })

  it("accepts an empty draft (all fields optional)", () => {
    expect(deliveryDetailsSchema.safeParse({}).success).toBe(true)
  })

  it("accepts explicit nulls (clearing a field)", () => {
    const parsed = deliveryDetailsSchema.safeParse({
      delivery_time: null,
      driver_note: null,
    })
    expect(parsed.success).toBe(true)
  })

  it.each([
    ["loaders above Yango's cap", { loaders: 3 }],
    ["negative loaders", { loaders: -1 }],
    ["fractional loaders", { loaders: 1.5 }],
    ["a non-ISO pickup date", { pickup_date: "20/08/2026" }],
    ["a 12h pickup time", { pickup_time: "2:30 PM" }],
    ["an out-of-range time", { pickup_time: "25:00" }],
    ["an unknown delivery class", { delivery_class: "moto" }],
    ["an unknown vehicle type", { vehicle_type: "truck" }],
    ["a driver note over 500 chars", { driver_note: "x".repeat(501) }],
  ])("rejects %s", (_label, patch) => {
    expect(deliveryDetailsSchema.safeParse(patch).success).toBe(false)
  })

  it("coerces string loaders from form input", () => {
    const parsed = deliveryDetailsSchema.safeParse({ loaders: "2" })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.loaders).toBe(2)
  })
})

describe("deliveryBodySchema", () => {
  it("requires a known action", () => {
    expect(
      deliveryBodySchema.safeParse({ action: "teleport", delivery: {} }).success
    ).toBe(false)
    expect(
      deliveryBodySchema.safeParse({ action: "save", delivery: {} }).success
    ).toBe(true)
  })

  it("lets quote/book/cancel_booking omit the delivery object", () => {
    for (const action of ["quote", "book", "cancel_booking"]) {
      const parsed = deliveryBodySchema.safeParse({ action })
      expect(parsed.success).toBe(true)
      if (parsed.success) expect(parsed.data.delivery).toEqual({})
    }
  })

  it("carries an amount-bound acknowledged_fee for cancel_booking", () => {
    const parsed = deliveryBodySchema.safeParse({
      action: "cancel_booking",
      acknowledged_fee: { amount: "12.50", currency: "GHS" },
    })
    expect(parsed.success).toBe(true)
    if (parsed.success)
      expect(parsed.data.acknowledged_fee).toEqual({
        amount: "12.50",
        currency: "GHS",
      })
    // an unknown fee is acknowledged explicitly with amount: null
    expect(
      deliveryBodySchema.safeParse({
        action: "cancel_booking",
        acknowledged_fee: { amount: null, currency: "GHS" },
      }).success
    ).toBe(true)
  })

  it("rejects the old bare-boolean acknowledgement (not bound to a fee)", () => {
    expect(
      deliveryBodySchema.safeParse({
        action: "cancel_booking",
        acknowledged_fee: true,
      }).success
    ).toBe(false)
  })
})

describe("missingForSchedule", () => {
  const complete = {
    delivery_class: "courier",
    vehicle_type: "van",
    pickup_date: "2026-08-20",
    pickup_time: "09:00",
  }

  it("passes when the four starred fields are present", () => {
    expect(missingForSchedule(complete)).toBeNull()
  })

  it("names every missing field, not just the first", () => {
    const msg = missingForSchedule({})
    expect(msg).toContain("pick-up date")
    expect(msg).toContain("pick-up time")
    expect(msg).toContain("delivery class")
    // No class chosen → cargo not chosen → vehicle is NOT demanded.
    expect(msg).not.toContain("vehicle type")
  })

  // cargo_type is a cargo-rate parameter — Yango ignores it for express and
  // courier, so only cargo requires a vehicle (user decision 2026-08-19).
  it("requires a vehicle only for the cargo class", () => {
    const noVehicle = { ...complete, vehicle_type: null }
    expect(missingForSchedule(noVehicle)).toBeNull() // courier
    expect(
      missingForSchedule({ ...noVehicle, delivery_class: "express" })
    ).toBeNull()
    expect(
      missingForSchedule({ ...noVehicle, delivery_class: "cargo" })
    ).toContain("vehicle type")
  })
})

describe("describeDelivery", () => {
  it("composes the activity summary in human labels, not API codes", () => {
    expect(
      describeDelivery({
        delivery_class: "cargo",
        vehicle_type: "lcv_l",
        loaders: 2,
        pickup_date: "2026-08-20",
        pickup_time: "14:30",
      })
    ).toBe("Cargo · LCV Large Body · 2 loaders · pickup 2026-08-20 14:30")
  })

  it("falls back to the raw code for an unknown value", () => {
    expect(describeDelivery({ vehicle_type: "hovercraft" })).toBe("hovercraft")
  })

  it("singularises one loader and skips zero", () => {
    expect(describeDelivery({ loaders: 1 })).toBe("1 loader")
    expect(describeDelivery({ loaders: 0 })).toBe("details saved")
  })

  it("falls back when nothing is set", () => {
    expect(describeDelivery({})).toBe("details saved")
  })
})

describe("confirmation codes switch (2026-09-30)", () => {
  it("accepts on/off and leaves it out when absent", () => {
    expect(deliveryDetailsSchema.safeParse({ confirmation_codes: false }).success).toBe(true)
    expect(deliveryDetailsSchema.safeParse({ confirmation_codes: true }).success).toBe(true)
    const absent = deliveryDetailsSchema.safeParse({})
    expect(absent.success && "confirmation_codes" in absent.data).toBe(false)
  })

  it("refuses null and non-booleans (the column is NOT NULL)", () => {
    expect(deliveryDetailsSchema.safeParse({ confirmation_codes: null }).success).toBe(false)
    expect(deliveryDetailsSchema.safeParse({ confirmation_codes: "off" }).success).toBe(false)
  })

  it("names only the exception on the timeline", () => {
    expect(describeDelivery({ delivery_class: "courier", confirmation_codes: true })).toBe(
      "Courier · confirmation codes on"
    )
    expect(describeDelivery({ delivery_class: "courier", confirmation_codes: false })).toBe("Courier")
  })
})

describe("pickup time Now (2026-09-25)", () => {
  it("stores the word now, never ASAP", () => {
    expect(PICKUP_NOW).toBe("now")
  })

  it("is accepted as a pickup time; other words are not", () => {
    expect(deliveryDetailsSchema.safeParse({ pickup_time: "now" }).success).toBe(true)
    expect(deliveryDetailsSchema.safeParse({ pickup_time: "asap" }).success).toBe(false)
    expect(deliveryDetailsSchema.safeParse({ pickup_time: "soon" }).success).toBe(false)
  })

  it("reads as now before booking, and now + the real booking time after", () => {
    const merged = { delivery_class: "courier", pickup_date: "2026-09-25", pickup_time: "now" }
    expect(describeDelivery(merged)).toBe("Courier · pickup 2026-09-25 now")
    expect(
      describeDelivery(merged, { bookedAt: new Date("2026-09-25T11:32:40Z") })
    ).toBe("Courier · pickup 2026-09-25 now (11:32)")
    expect(describeDelivery(merged).toLowerCase()).not.toContain("asap")
  })

  it("leaves clock slots exactly as they were", () => {
    expect(
      describeDelivery(
        { pickup_date: "2026-08-20", pickup_time: "14:30" },
        { bookedAt: new Date("2026-08-20T09:00:00Z") }
      )
    ).toBe("pickup 2026-08-20 14:30")
  })

  it("booking with Now moves the pickup date to the day it went through", () => {
    const bookedAt = new Date("2026-09-26T08:05:00Z")
    expect(withNowPickup({ pickup_date: "2026-09-25", pickup_time: "now" }, bookedAt)).toEqual({
      pickup_date: "2026-09-26",
      pickup_time: "now",
    })
    const slot = { pickup_date: "2026-09-27", pickup_time: "09:30" }
    expect(withNowPickup(slot, bookedAt)).toEqual(slot)
  })
})
