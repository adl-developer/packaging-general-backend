import {
  deliveryClassLabel,
  nextPickupMorning,
  pickDeliveryClass,
} from "../delivery-class"

const L = { courier_max_kg: 20, cargo_s_max_kg: 300, cargo_m_max_kg: 700 }

describe("pickDeliveryClass", () => {
  it("courier up to and INCLUDING the cap", () => {
    expect(pickDeliveryClass(0, L)).toEqual({ taxi_class: "courier" })
    expect(pickDeliveryClass(20_000, L)).toEqual({ taxi_class: "courier" })
  })

  it("small van above the courier cap up to 300 kg", () => {
    expect(pickDeliveryClass(20_001, L)).toEqual({ taxi_class: "cargo", cargo_type: "van" })
    expect(pickDeliveryClass(300_000, L)).toEqual({ taxi_class: "cargo", cargo_type: "van" })
  })

  it("medium van up to 700 kg, nothing above", () => {
    expect(pickDeliveryClass(300_001, L)).toEqual({ taxi_class: "cargo", cargo_type: "lcv_m" })
    expect(pickDeliveryClass(700_000, L)).toEqual({ taxi_class: "cargo", cargo_type: "lcv_m" })
    expect(pickDeliveryClass(700_001, L)).toBeNull()
  })

  it("rejects a non-finite or negative weight", () => {
    expect(pickDeliveryClass(NaN, L)).toBeNull()
    expect(pickDeliveryClass(-1, L)).toBeNull()
  })
})

describe("nextPickupMorning", () => {
  it("is 09:00 UTC (Accra) the next day", () => {
    expect(nextPickupMorning(new Date("2026-09-08T18:30:00Z"))).toBe("2026-09-09T09:00:00Z")
    // late evening still means tomorrow, not the day after
    expect(nextPickupMorning(new Date("2026-09-08T23:59:00Z"))).toBe("2026-09-09T09:00:00Z")
  })

  it("skips Sunday to Monday", () => {
    // Saturday 2026-09-12 → tomorrow is Sunday → Monday 14th
    expect(nextPickupMorning(new Date("2026-09-12T10:00:00Z"))).toBe("2026-09-14T09:00:00Z")
  })
})

describe("deliveryClassLabel", () => {
  it("names each class for people", () => {
    expect(deliveryClassLabel({ taxi_class: "courier" })).toBe("Courier")
    expect(deliveryClassLabel({ taxi_class: "cargo", cargo_type: "van" })).toBe("Cargo, Small van")
    expect(deliveryClassLabel({ taxi_class: "cargo", cargo_type: "lcv_m" })).toBe("Cargo, Medium van")
    expect(deliveryClassLabel(null)).toBe("Not quotable")
  })
})
