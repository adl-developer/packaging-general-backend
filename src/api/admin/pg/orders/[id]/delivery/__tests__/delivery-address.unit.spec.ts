import {
  addressEditBlocker,
  addressEditSchema,
  describeAddressChanges,
  normalizeGhanaPhone,
  planAddressUpdate,
  recipientNameOf,
  quoteContextFromOrder,
} from "../delivery-address"

const CURRENT = {
  id: "addr_1",
  first_name: "Ama",
  last_name: "Mensah",
  phone: "+233241234567",
  address_1: "12 Oxford St, Osu",
  city: "Accra",
  metadata: { instructions: "Blue gate", lat: 5.556, lng: -0.182, extra: "keep me" },
}

const INPUT = {
  recipient_name: "Ama Mensah",
  phone: "+233241234567",
  address: "12 Oxford St, Osu",
  instructions: "Blue gate",
}

describe("normalizeGhanaPhone", () => {
  it("accepts the shapes checkout accepts and returns E.164", () => {
    expect(normalizeGhanaPhone("024 123 4567")).toBe("+233241234567")
    expect(normalizeGhanaPhone("+233 24 123 4567")).toBe("+233241234567")
    expect(normalizeGhanaPhone("00233241234567")).toBe("+233241234567")
    expect(normalizeGhanaPhone("241234567")).toBe("+233241234567")
  })

  it("rejects non-Ghana and malformed numbers", () => {
    expect(normalizeGhanaPhone("+44 20 7946 0958")).toBeNull()
    expect(normalizeGhanaPhone("024123")).toBeNull()
    expect(normalizeGhanaPhone("0141234567")).toBeNull()
    expect(normalizeGhanaPhone("abc")).toBeNull()
  })
})

describe("recipientNameOf", () => {
  it("joins first and last name", () => {
    expect(recipientNameOf({ first_name: "Ama", last_name: "Mensah" })).toBe("Ama Mensah")
  })

  it("does not repeat a one-word name checkout stored twice", () => {
    expect(recipientNameOf({ first_name: "Kofi", last_name: "Kofi" })).toBe("Kofi")
  })

  it("copes with missing parts", () => {
    expect(recipientNameOf({ first_name: "Kofi", last_name: null })).toBe("Kofi")
    expect(recipientNameOf(null)).toBe("")
  })
})

describe("addressEditSchema", () => {
  it("accepts a full payload and trims text", () => {
    const parsed = addressEditSchema.safeParse({
      ...INPUT,
      recipient_name: "  Ama Mensah ",
      pin: { lat: 5.6, lng: -0.19 },
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(parsed.data.recipient_name).toBe("Ama Mensah")
  })

  it("requires a name, phone and address", () => {
    expect(addressEditSchema.safeParse({ ...INPUT, recipient_name: " " }).success).toBe(false)
    expect(addressEditSchema.safeParse({ ...INPUT, address: "" }).success).toBe(false)
    expect(addressEditSchema.safeParse({ ...INPUT, phone: "" }).success).toBe(false)
  })

  it("rejects an invalid phone with the checkout wording", () => {
    const parsed = addressEditSchema.safeParse({ ...INPUT, phone: "12345" })
    expect(parsed.success).toBe(false)
    if (!parsed.success) expect(parsed.error.issues[0].message).toMatch(/valid Ghana phone number/)
  })

  it("rejects a pin outside Ghana", () => {
    expect(addressEditSchema.safeParse({ ...INPUT, pin: { lat: 51.5, lng: -0.12 } }).success).toBe(false)
  })

  it("allows blank instructions and no pin", () => {
    expect(addressEditSchema.safeParse({ ...INPUT, instructions: "" }).success).toBe(true)
    expect(addressEditSchema.safeParse({ ...INPUT, instructions: undefined }).success).toBe(true)
  })
})

describe("planAddressUpdate", () => {
  it("returns null when nothing changed (phone compared after normalising)", () => {
    expect(planAddressUpdate(CURRENT, { ...INPUT, phone: "024 123 4567" })).toBeNull()
  })

  it("writes only the edited fields and keeps other metadata", () => {
    const plan = planAddressUpdate(CURRENT, { ...INPUT, address: "4 Ring Rd, Labone" })!
    expect(plan.update).toEqual({
      id: "addr_1",
      first_name: "Ama",
      last_name: "Mensah",
      phone: "+233241234567",
      address_1: "4 Ring Rd, Labone",
      metadata: { instructions: "Blue gate", lat: 5.556, lng: -0.182, extra: "keep me" },
    })
    expect(plan.changes).toEqual([
      { field: "address", from: "12 Oxford St, Osu", to: "4 Ring Rd, Labone" },
    ])
    expect(plan.pinMoved).toBe(false)
  })

  it("splits the name like checkout, without duplicating a single word", () => {
    const plan = planAddressUpdate(CURRENT, { ...INPUT, recipient_name: "Yaw Boateng Jnr" })!
    expect(plan.update.first_name).toBe("Yaw")
    expect(plan.update.last_name).toBe("Boateng Jnr")
    const single = planAddressUpdate(CURRENT, { ...INPUT, recipient_name: "Yaw" })!
    expect(single.update.first_name).toBe("Yaw")
    expect(single.update.last_name).toBe("")
  })

  it("treats a checkout one-word name as unchanged", () => {
    const kofi = { ...CURRENT, first_name: "Kofi", last_name: "Kofi" }
    expect(planAddressUpdate(kofi, { ...INPUT, recipient_name: "Kofi" })).toBeNull()
  })

  it("moves the pin and flags it", () => {
    const plan = planAddressUpdate(CURRENT, { ...INPUT, pin: { lat: 5.6, lng: -0.2 } })!
    expect(plan.pinMoved).toBe(true)
    expect(plan.update.metadata).toMatchObject({ lat: 5.6, lng: -0.2, extra: "keep me" })
    expect(plan.changes).toEqual([
      { field: "pin", from: "(5.55600, -0.18200)", to: "(5.60000, -0.20000)" },
    ])
  })

  it("ignores a pin that is the same point", () => {
    expect(planAddressUpdate(CURRENT, { ...INPUT, pin: { lat: 5.556, lng: -0.182 } })).toBeNull()
  })

  it("keeps the stored pin when none is sent", () => {
    const plan = planAddressUpdate(CURRENT, { ...INPUT, instructions: "Red gate" })!
    expect(plan.update.metadata).toMatchObject({ lat: 5.556, lng: -0.182, instructions: "Red gate" })
  })

  it("sets a pin on an order that had none", () => {
    const noPin = { ...CURRENT, metadata: { instructions: "Blue gate" } }
    const plan = planAddressUpdate(noPin, { ...INPUT, pin: { lat: 5.6, lng: -0.2 } })!
    expect(plan.pinMoved).toBe(true)
    expect(plan.changes[0]).toEqual({ field: "pin", from: null, to: "(5.60000, -0.20000)" })
  })

  it("reads instructions stored under the older key", () => {
    const legacy = { ...CURRENT, metadata: { delivery_instructions: "Blue gate", lat: 5.556, lng: -0.182 } }
    expect(planAddressUpdate(legacy, INPUT)).toBeNull()
  })
})

describe("describeAddressChanges", () => {
  it("names every change in plain words", () => {
    expect(
      describeAddressChanges([
        { field: "address", from: "12 Oxford St", to: "4 Ring Rd" },
        { field: "phone", from: "+233241234567", to: "+233501234567" },
        { field: "pin", from: null, to: "(5.60000, -0.20000)" },
      ])
    ).toBe(
      'changed the delivery address from "12 Oxford St" to "4 Ring Rd"; changed the recipient phone from +233241234567 to +233501234567; set the delivery map pin (5.60000, -0.20000)'
    )
  })

  it("describes a moved pin and cleared instructions", () => {
    expect(
      describeAddressChanges([
        { field: "pin", from: "(5.55600, -0.18200)", to: "(5.60000, -0.20000)" },
        { field: "instructions", from: "Blue gate", to: "" },
      ])
    ).toBe(
      'moved the delivery map pin from (5.55600, -0.18200) to (5.60000, -0.20000); cleared the delivery instructions (were "Blue gate")'
    )
  })
})

describe("addressEditBlocker", () => {
  it("allows open delivery orders", () => {
    expect(addressEditBlocker({ stage: "new", fulfillment: "delivery", bookingLive: false })).toBeNull()
    expect(addressEditBlocker({ stage: "in_transit", fulfillment: "delivery", bookingLive: false })).toBeNull()
  })

  it("refuses pickup, delivered, cancelled and live bookings", () => {
    expect(addressEditBlocker({ stage: "new", fulfillment: "pickup", bookingLive: false })).toMatch(/pickup order/)
    expect(addressEditBlocker({ stage: "delivered", fulfillment: "delivery", bookingLive: false })).toMatch(/delivered/)
    expect(addressEditBlocker({ stage: "cancelled", fulfillment: "delivery", bookingLive: false })).toMatch(/cancelled/)
    expect(addressEditBlocker({ stage: "scheduled", fulfillment: "delivery", bookingLive: true })).toMatch(/Cancel the booking/)
  })
})

describe("quoteContextFromOrder", () => {
  it("maps order lines to the checkout quote context with the new pin", () => {
    const ctx = quoteContextFromOrder(
      [
        { detail: { quantity: 3 }, metadata: null, variant: { weight: 400, length: 300, width: 200, height: 100 }, product: { weight: 500 } },
        { detail: { quantity: 1 }, metadata: { pg_platform_fee: true }, variant: null, product: null },
      ],
      { lat: 5.6, lng: -0.2 }
    )
    expect(ctx).toEqual({
      items: [
        { quantity: 3, metadata: null, variant: { weight: 400, length: 300, width: 200, height: 100 }, product: { weight: 500 } },
        { quantity: 1, metadata: { pg_platform_fee: true }, variant: null, product: null },
      ],
      shipping_address: { metadata: { lat: 5.6, lng: -0.2 } },
    })
  })
})
