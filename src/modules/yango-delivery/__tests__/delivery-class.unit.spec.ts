import {
  COURIER_LIMITS,
  deliveryClassLabel,
  flatPack,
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

describe("flatPack", () => {
  it("folds a box to (L + W) × (W + H), longest side first, 8 mm thick", () => {
    expect(flatPack({ length: 600, width: 600, height: 600 })).toEqual({
      long_mm: 1200,
      short_mm: 1200,
      thickness_mm: 8,
      litres: 11.52,
    })
    // Everyday Box 378 × 287 × 272 → 665 × 559
    const everyday = flatPack({ length: 378, width: 287, height: 272 })
    expect(everyday).toMatchObject({ long_mm: 665, short_mm: 559 })
    expect(everyday!.litres).toBeCloseTo(2.97388, 5)
  })

  it("is null without all three dimensions", () => {
    expect(flatPack({ length: 300, width: 200, height: null })).toBeNull()
    expect(flatPack({ length: 0, width: 200, height: 100 })).toBeNull()
    expect(flatPack(null)).toBeNull()
  })
})

describe("pickDeliveryClass — courier load (flat-packed boxes)", () => {
  const fits = { litres: 150, oversize_units: 0 }

  it("the limits are Yango's courier box and the user's five-unit allowance", () => {
    expect(COURIER_LIMITS).toEqual({ volume_litres: 200, max_side_mm: 800, oversize_units: 5 })
  })

  it("a load that fits stays courier", () => {
    expect(pickDeliveryClass(2_400, L, fits)).toEqual({ taxi_class: "courier" })
    expect(pickDeliveryClass(2_400, L, { litres: 200, oversize_units: 5 })).toEqual({
      taxi_class: "courier",
    })
  })

  it("more than 200 litres moves to cargo", () => {
    expect(pickDeliveryClass(2_400, L, { litres: 200.01, oversize_units: 0 })).toEqual({
      taxi_class: "cargo",
      cargo_type: "van",
    })
  })

  it("more than five units longer than 80 cm moves to cargo", () => {
    expect(pickDeliveryClass(2_400, L, { litres: 70, oversize_units: 6 })).toEqual({
      taxi_class: "cargo",
      cargo_type: "van",
    })
  })

  it("the weight ladder still decides above the courier cap", () => {
    expect(pickDeliveryClass(400_000, L, fits)).toEqual({ taxi_class: "cargo", cargo_type: "lcv_m" })
    expect(pickDeliveryClass(700_001, L, fits)).toBeNull()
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
