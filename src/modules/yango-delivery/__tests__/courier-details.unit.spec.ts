import {
  carryCourierPhone,
  customerCourier,
  formatCourierPhone,
  phoneFromForwarding,
  phoneNeedsRefresh,
  trackingPageCourier,
  vehicleLine,
} from "../courier-details"
import type { ClaimProgress } from "../claim-progress"

const NOW = new Date("2026-09-24T10:00:00Z")

const progress = (over: Partial<ClaimProgress> = {}): ClaimProgress => ({
  courier_name: "Kwame A.",
  legal_name: null,
  transport_type: "car",
  car_model: "Toyota Corolla",
  car_number: "GR 1234-24",
  eta_minutes: 20,
  pickup: { status: "visited", expected: null, actual: null },
  dropoff: { status: "pending", expected: null, actual: null },
  updated_at: NOW.toISOString(),
  courier_phone: "+233302000000",
  courier_phone_ext: "0163",
  courier_phone_expires_at: "2026-09-24T11:00:00.000Z",
  ...over,
})

describe("customerCourier", () => {
  it.each(["pickuped", "delivery_arrived", "ready_for_delivery_confirmation", "pay_waiting"])(
    "shares the courier once the order is on its way (%s)",
    (status) => {
      expect(customerCourier(status, progress())).toEqual({
        name: "Kwame A.",
        vehicle: "Toyota Corolla, GR 1234-24",
        phone: "+233302000000",
        ext: "0163",
      })
    }
  )

  it.each([
    "accepted",
    "performer_lookup",
    "performer_found",
    "pickup_arrived",
    "ready_for_pickup_confirmation",
    "delivered",
    "delivered_finish",
    "cancelled",
    "returning",
  ])("shares nothing before pickup or after the trip (%s)", (status) => {
    expect(customerCourier(status, progress())).toBeNull()
  })

  it("is null without a snapshot or with nothing worth showing", () => {
    expect(customerCourier("pickuped", null)).toBeNull()
    expect(
      customerCourier(
        "pickuped",
        progress({
          courier_name: null,
          car_model: null,
          car_number: null,
          transport_type: null,
          courier_phone: null,
        })
      )
    ).toBeNull()
  })

  it("drops the parts Yango didn't send", () => {
    expect(
      customerCourier("pickuped", progress({ car_model: null, courier_phone: null, courier_phone_ext: null }))
    ).toEqual({ name: "Kwame A.", vehicle: "GR 1234-24", phone: null, ext: null })
  })
})

describe("vehicleLine", () => {
  it("prefers model + plate, falls back to the transport type", () => {
    expect(vehicleLine(progress())).toBe("Toyota Corolla, GR 1234-24")
    expect(vehicleLine(progress({ car_number: null }))).toBe("Toyota Corolla")
    expect(vehicleLine(progress({ car_model: null, car_number: null }))).toBe("Car")
    expect(vehicleLine(progress({ car_model: null, car_number: null, transport_type: null }))).toBeNull()
  })
})

describe("phoneFromForwarding", () => {
  it("reads phone, ext and turns the TTL into an expiry", () => {
    expect(phoneFromForwarding({ phone: "+233302000000", ext: "0163", ttl_seconds: 600 }, NOW)).toEqual({
      courier_phone: "+233302000000",
      courier_phone_ext: "0163",
      courier_phone_expires_at: "2026-09-24T10:10:00.000Z",
    })
  })

  it("treats an empty ext and a missing TTL as absent", () => {
    expect(phoneFromForwarding({ phone: " +233302000000 ", ext: "", ttl_seconds: undefined as never }, NOW)).toEqual({
      courier_phone: "+233302000000",
      courier_phone_ext: null,
      courier_phone_expires_at: null,
    })
  })

  it("is null when there is no usable number", () => {
    expect(phoneFromForwarding({ phone: "", ext: "1", ttl_seconds: 60 }, NOW)).toBeNull()
    expect(phoneFromForwarding(null as never, NOW)).toBeNull()
  })
})

describe("phoneNeedsRefresh", () => {
  it("refreshes when missing, without expiry, or within 10 minutes of expiring", () => {
    expect(phoneNeedsRefresh(progress({ courier_phone: null }), NOW)).toBe(true)
    expect(phoneNeedsRefresh(progress({ courier_phone_expires_at: null }), NOW)).toBe(true)
    expect(phoneNeedsRefresh(progress({ courier_phone_expires_at: "2026-09-24T10:09:00Z" }), NOW)).toBe(true)
    expect(phoneNeedsRefresh(progress({ courier_phone_expires_at: "2026-09-24T10:30:00Z" }), NOW)).toBe(false)
    expect(phoneNeedsRefresh(null, NOW)).toBe(true)
  })
})

describe("carryCourierPhone", () => {
  it("carries the saved number forward for the same courier", () => {
    expect(carryCourierPhone(progress(), "Kwame A.")).toEqual({
      courier_phone: "+233302000000",
      courier_phone_ext: "0163",
      courier_phone_expires_at: "2026-09-24T11:00:00.000Z",
    })
  })

  it("drops it when Yango reassigned the delivery to someone else", () => {
    expect(carryCourierPhone(progress(), "Ama B.")).toEqual({})
    expect(carryCourierPhone(null, "Kwame A.")).toEqual({})
  })
})

describe("formatCourierPhone", () => {
  it("shows the extension when there is one", () => {
    expect(formatCourierPhone("+233302000000", "0163")).toBe("+233302000000 ext 0163")
    expect(formatCourierPhone("+233302000000", null)).toBe("+233302000000")
  })
})

describe("trackingPageCourier", () => {
  const assignment = (over: Record<string, unknown> = {}) => ({
    stage: "in_transit",
    yango_claim_id: "claim_1",
    yango_status: "pickuped",
    yango_progress: progress(),
    yango_tracking_url: "https://yango.example/share/abc",
    ...over,
  })

  it("shows the courier and Yango's live link while the order is on its way", () => {
    expect(trackingPageCourier(assignment())).toEqual({
      name: "Kwame A.",
      vehicle: "Toyota Corolla, GR 1234-24",
      phone: "+233302000000",
      ext: "0163",
      tracking_url: "https://yango.example/share/abc",
    })
  })

  it("shows the live link alone when Yango sent no courier details", () => {
    expect(trackingPageCourier(assignment({ yango_progress: null }))).toEqual({
      name: null,
      vehicle: null,
      phone: null,
      ext: null,
      tracking_url: "https://yango.example/share/abc",
    })
  })

  it("shows nothing before pickup, once delivered, or without a booking", () => {
    expect(trackingPageCourier(assignment({ yango_status: "performer_found" }))).toBeNull()
    // Staff marked it delivered while Yango still said on the way.
    expect(trackingPageCourier(assignment({ stage: "delivered" }))).toBeNull()
    expect(trackingPageCourier(assignment({ yango_claim_id: null }))).toBeNull()
    expect(trackingPageCourier(null)).toBeNull()
    expect(
      trackingPageCourier(assignment({ yango_progress: null, yango_tracking_url: null }))
    ).toBeNull()
  })
})

describe("Cyrillic lookalike letters in plates (seen live 2026-09-25)", () => {
  // Yango sent "TVS Bike" / "М-25-НD416" with CYRILLIC М and Н. GSM-7 has no
  // Cyrillic, so the SMS cleanup dropped them and the text read "-25-D416".
  const cyrillic = "М-25-НD416"

  it("turns lookalike Cyrillic letters into their Latin twins", () => {
    expect(vehicleLine(progress({ car_model: "TVS Bike", car_number: cyrillic }))).toBe(
      "TVS Bike, M-25-HD416"
    )
    expect(vehicleLine(progress({ car_model: "Bajaj Bike", car_number: "М-22-GТ2230" }))).toBe(
      "Bajaj Bike, M-22-GT2230"
    )
  })

  it("reaches every channel through customerCourier", () => {
    expect(customerCourier("pickuped", progress({ car_model: "TVS Bike", car_number: cyrillic }))?.vehicle).toBe(
      "TVS Bike, M-25-HD416"
    )
  })
})
