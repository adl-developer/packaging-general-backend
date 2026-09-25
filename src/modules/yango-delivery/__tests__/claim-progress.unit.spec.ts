import { describeProgress, summarizeClaim } from "../claim-progress"
import type { Claim } from "../types"

const NOW = new Date("2026-09-14T13:41:02Z")

const base = (over: Partial<Claim>): Claim =>
  ({
    id: "claim_1",
    version: 3,
    status: "performer_found",
    eta: 25,
    performer_info: {
      courier_name: "Kwame A.",
      legal_name: "Yango Delivery Partner Ltd",
      transport_type: "motorcycle",
      car_model: "Honda CG125",
      car_number: "GR 1234-24",
    },
    route_points: [
      { id: 1, type: "source", visit_status: "pending", visited_at: { expected: "2026-09-15T09:12:00Z" } },
      { id: 2, type: "destination", visit_status: "pending", visited_at: { expected: "2026-09-15T09:48:00Z" } },
    ],
    ...over,
  }) as unknown as Claim

describe("summarizeClaim", () => {
  it("captures the courier, vehicle, ETA and both stops once a courier is found", () => {
    expect(summarizeClaim(base({}), NOW)).toEqual({
      courier_name: "Kwame A.",
      legal_name: "Yango Delivery Partner Ltd",
      transport_type: "motorcycle",
      car_model: "Honda CG125",
      car_number: "GR 1234-24",
      eta_minutes: 25,
      pickup: { status: "pending", expected: "2026-09-15T09:12:00Z", actual: null },
      dropoff: { status: "pending", expected: "2026-09-15T09:48:00Z", actual: null },
      updated_at: "2026-09-14T13:41:02.000Z",
    })
  })

  it("has no courier block before one is assigned, but still keeps the stops and ETA", () => {
    const p = summarizeClaim(base({ status: "performer_lookup", performer_info: undefined, eta: 40 }), NOW)
    expect(p).toMatchObject({ courier_name: null, car_number: null, eta_minutes: 40 })
    expect(p?.pickup.status).toBe("pending")
  })

  it("records actual visit times as the stops are visited", () => {
    const p = summarizeClaim(
      base({
        status: "pickuped",
        route_points: [
          { id: 1, type: "source", visit_status: "visited", visited_at: { actual: "2026-09-15T09:10:00Z" } },
          { id: 2, type: "destination", visit_status: "pending", visited_at: { expected: "2026-09-15T09:48:00Z" } },
        ] as never,
      }),
      NOW
    )
    expect(p?.pickup).toEqual({ status: "visited", expected: null, actual: "2026-09-15T09:10:00Z" })
    expect(p?.dropoff.status).toBe("pending")
  })

  it("tolerates a claim with no route points at all", () => {
    const p = summarizeClaim(base({ route_points: undefined, eta: undefined }), NOW)
    expect(p?.pickup).toEqual({ status: null, expected: null, actual: null })
    expect(p?.eta_minutes).toBeNull()
  })
})

describe("describeProgress — the banner's live line", () => {
  const p = summarizeClaim(base({}), NOW)!

  it("names the courier and vehicle and says where they are heading", () => {
    expect(describeProgress("performer_found", p)).toBe(
      "Kwame A. · Honda CG125, GR 1234-24 · heading to your pickup, ETA 25 min"
    )
  })

  it("follows the status through the delivery", () => {
    expect(describeProgress("performer_lookup", { ...p, courier_name: null, car_number: null })).toBe(
      "Searching for a courier"
    )
    expect(describeProgress("pickup_arrived", p)).toBe("Kwame A. · Honda CG125, GR 1234-24 · at your pickup point")
    expect(describeProgress("pickuped", p)).toBe(
      "Kwame A. · Honda CG125, GR 1234-24 · items collected, on the way to the customer, ETA 25 min"
    )
    expect(describeProgress("delivery_arrived", p)).toBe("Kwame A. · Honda CG125, GR 1234-24 · arrived at the customer")
    expect(describeProgress("delivered", p)).toBe("Kwame A. · Honda CG125, GR 1234-24 · delivered")
    expect(describeProgress("accepted", null)).toBe("Booked: Yango will assign a courier close to the pickup time")
  })

  it("leaves out an unknown ETA and vehicle without leaving gaps", () => {
    expect(describeProgress("performer_found", { ...p, eta_minutes: null, car_model: null, car_number: null, transport_type: null })).toBe(
      "Kwame A. · heading to your pickup"
    )
  })
})

describe("describeProgress: live Yango vehicle (2026-09-25)", () => {
  it("names the bike model and plate as Yango sends them, in Latin letters", () => {
    // Yango sent "Royal Star Bike" + "М26GС1487" with CYRILLIC М and С; the
    // banner showed "car М26GС1487" while Yango's own page said the bike.
    const p = summarizeClaim(
      base({
        performer_info: {
          courier_name: "Asilevi Tetteh Eric",
          transport_type: "car",
          car_model: "Royal Star Bike",
          car_number: "М26GС1487",
        },
        eta: 18,
      }),
      NOW
    )!
    expect(describeProgress("performer_found", p)).toBe(
      "Asilevi Tetteh Eric · Royal Star Bike, M26GC1487 · heading to your pickup, ETA 18 min"
    )
  })
})
