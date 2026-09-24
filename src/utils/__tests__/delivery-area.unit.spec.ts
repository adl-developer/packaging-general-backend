import {
  BORDER_TOLERANCE_M,
  MISSING_PIN_MESSAGE,
  OUTSIDE_DELIVERY_AREA_MESSAGE,
  checkDeliveryArea,
  distanceToRingM,
  isWithinGreaterAccra,
  pinOf,
} from "../delivery-area"
import { GREATER_ACCRA_RING } from "../greater-accra-boundary"

/** Town centres, [lat, lng]. Border-adjacent ones checked against the full
 *  GSS outline when the simplified ring was generated (2026-09-24). */
const INSIDE: Record<string, [number, number]> = {
  "Accra Central": [5.5502, -0.2174],
  Tema: [5.6698, -0.0166],
  "Business Location (Spintex)": [5.645268, -0.114049],
  Madina: [5.6819, -0.1654],
  Amasaman: [5.7016, -0.2997],
  Weija: [5.558, -0.335],
  Dodowa: [5.8826, -0.0985], // Shai-Osudoku, 1.4 km inside the line
  Prampram: [5.7106, 0.113],
  "Ada Foah": [5.7837, 0.6307], // far east end of the region
}

const OUTSIDE: Record<string, [number, number]> = {
  Kasoa: [5.5345, -0.419], // Central Region, 448 m past the western line
  Nsawam: [5.8089, -0.3503],
  Aburi: [5.8483, -0.1753],
  Akosombo: [6.296, 0.053],
  Sogakope: [6.008, 0.593],
  Aflao: [6.1167, 1.1917],
  "Cape Coast": [5.1053, -1.2466],
  Kumasi: [6.6885, -1.6244],
  Tamale: [9.4075, -0.8533],
}

describe("isWithinGreaterAccra", () => {
  it.each(Object.entries(INSIDE))("%s is inside", (_name, [lat, lng]) => {
    expect(isWithinGreaterAccra(lat, lng)).toBe(true)
  })

  it.each(Object.entries(OUTSIDE))("%s is outside", (_name, [lat, lng]) => {
    expect(isWithinGreaterAccra(lat, lng)).toBe(false)
  })

  it("keeps Kasoa outside even with the border tolerance", () => {
    const [lat, lng] = OUTSIDE.Kasoa
    expect(distanceToRingM(GREATER_ACCRA_RING, lat, lng)).toBeGreaterThan(BORDER_TOLERANCE_M)
  })

  it("accepts a pin just outside the line, within the tolerance", () => {
    // Nudge a western border vertex ~100 m further west (outward).
    const [lat, lng] = GREATER_ACCRA_RING[0]
    const nudged = lng - 100 / (111_320 * Math.cos((lat * Math.PI) / 180))
    const d = distanceToRingM(GREATER_ACCRA_RING, lat, nudged)
    expect(d).toBeGreaterThan(0)
    expect(d).toBeLessThanOrEqual(BORDER_TOLERANCE_M)
    expect(isWithinGreaterAccra(lat, nudged)).toBe(true)
  })

  it("rejects non-numbers", () => {
    expect(isWithinGreaterAccra(Number.NaN, -0.2)).toBe(false)
    expect(isWithinGreaterAccra(5.55, Number.POSITIVE_INFINITY)).toBe(false)
  })

  it("measures distance in metres", () => {
    // 0.01 deg of latitude ≈ 1.11 km from a point on a vertex.
    const [lat, lng] = GREATER_ACCRA_RING[10]
    expect(distanceToRingM(GREATER_ACCRA_RING, lat, lng)).toBeLessThan(1)
  })
})

describe("checkDeliveryArea", () => {
  const [accraLat, accraLng] = INSIDE["Accra Central"]
  const [kumasiLat, kumasiLng] = OUTSIDE.Kumasi

  it("allows everything when the switch is off", () => {
    expect(checkDeliveryArea({ accraOnly: false, lat: kumasiLat, lng: kumasiLng })).toEqual({ ok: true })
    expect(checkDeliveryArea({ accraOnly: false, lat: undefined, lng: undefined })).toEqual({ ok: true })
  })

  it("allows a pin inside Greater Accra", () => {
    expect(checkDeliveryArea({ accraOnly: true, lat: accraLat, lng: accraLng })).toEqual({ ok: true })
  })

  it("refuses a pin outside with the contact-us message", () => {
    expect(checkDeliveryArea({ accraOnly: true, lat: kumasiLat, lng: kumasiLng })).toEqual({
      ok: false,
      reason: "outside",
      message: OUTSIDE_DELIVERY_AREA_MESSAGE,
    })
  })

  it("refuses a missing or non-numeric pin rather than waving it through", () => {
    for (const [lat, lng] of [
      [undefined, undefined],
      [null, -0.2],
      ["5.55", "-0.2"],
    ]) {
      expect(checkDeliveryArea({ accraOnly: true, lat, lng })).toEqual({
        ok: false,
        reason: "missing_pin",
        message: MISSING_PIN_MESSAGE,
      })
    }
  })

  it("uses no em dashes in customer copy", () => {
    expect(OUTSIDE_DELIVERY_AREA_MESSAGE).not.toContain("—")
    expect(MISSING_PIN_MESSAGE).not.toContain("—")
  })
})

describe("pinOf", () => {
  it("reads metadata.lat/lng off an address", () => {
    expect(pinOf({ metadata: { lat: 5.5, lng: -0.2, instructions: "x" } })).toEqual({ lat: 5.5, lng: -0.2 })
  })

  it("returns nothing for an address id, null or an address without metadata", () => {
    expect(pinOf("addr_123")).toEqual({ lat: undefined, lng: undefined })
    expect(pinOf(null)).toEqual({ lat: undefined, lng: undefined })
    expect(pinOf({ address_1: "x" })).toEqual({ lat: undefined, lng: undefined })
  })
})
