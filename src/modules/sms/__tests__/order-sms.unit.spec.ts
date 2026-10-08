/**
 * Every SMS body must be GSM-7 and fit its segment budget. Seen on
 * PG-2026-024 (2026-09-17): "GH₵563.12 … — Packaging General" plus a 140-char
 * link sent as 4 UCS-2 segments; the same words in GSM-7 with the short link
 * are 1.
 */
import { isGsm7 } from "../../../utils/gsm7"
import { formatAmount, orderPlacedSms, orderStatusSms } from "../templates/order-sms"

const TRACK = "https://app.packaginggeneral.com/t/24.iG3oqsoDWx"

describe("formatAmount", () => {
  it("writes the ISO code, never the cedi sign", () => {
    expect(formatAmount(563.12)).toBe("GHS 563.12")
    expect(formatAmount(563.12, "ghs")).toBe("GHS 563.12")
    expect(formatAmount(40, "GHS")).toBe("GHS 40.00")
    expect(isGsm7(formatAmount(1234.5))).toBe(true)
  })
})

describe("orderPlacedSms", () => {
  it("is GSM-7 and one segment with the short link", () => {
    const body = orderPlacedSms({
      orderNumber: "PG-2026-024",
      name: "Steve",
      total: 563.12,
      currencyCode: "ghs",
      trackUrl: TRACK,
    })
    expect(body).toBe(
      "Hi Steve, thanks for your order! PG-2026-024 received. Total GHS 563.12. Track: https://app.packaginggeneral.com/t/24.iG3oqsoDWx - Packaging General"
    )
    expect(isGsm7(body)).toBe(true)
    expect(body.length).toBeLessThanOrEqual(160)
  })

  it("sanitises a name that would otherwise flip the encoding", () => {
    const body = orderPlacedSms({ orderNumber: "PG-1", name: "Ọlá — “A”" })
    expect(isGsm7(body)).toBe(true)
    expect(body.startsWith('Hi Ola - "A", ')).toBe(true)
  })
})

describe("orderStatusSms", () => {
  it.each([
    ["processing", 160],
    // Two segments since the "delivery already paid" line (2026-10-08).
    ["shipped", 306],
    ["delivered", 160],
    ["canceled", 160],
  ] as const)(
    "%s is GSM-7 and fits %i characters",
    (status, budget) => {
      const body = orderStatusSms(status, { orderNumber: "PG-ORD-K5XN3V", trackUrl: TRACK })
      expect(body).not.toBeNull()
      expect(isGsm7(body!)).toBe(true)
      expect(body!.length).toBeLessThanOrEqual(budget)
      expect(body).not.toContain("—")
    }
  )
})

describe("pickup orders (self-pickup, 2026-09-22)", () => {
  const pickup = {
    address: "12 Spintex Rd",
    city: "Accra",
    phone: "0244000000",
    mapsUrl: "https://maps.google.com/?q=5.63,-0.13",
  }

  it("tells the customer where to collect, who to call, and the map", () => {
    const body = orderStatusSms("ready_for_pickup", {
      orderNumber: "PG-2026-031",
      method: "pickup",
      pickup,
      trackUrl: TRACK,
    })!
    expect(body).toContain("PG-2026-031 is ready for pickup at 12 Spintex Rd, Accra.")
    expect(body).toContain("Call 0244000000")
    expect(body).toContain("Map: https://maps.google.com/?q=5.63,-0.13")
    // The address + number ARE the message — no second link.
    expect(body).not.toContain(TRACK)
    expect(isGsm7(body)).toBe(true)
    expect(body.length).toBeLessThanOrEqual(306) // two segments at most
  })

  it("still reads sensibly without a pickup point", () => {
    const body = orderStatusSms("ready_for_pickup", { orderNumber: "PG-1", method: "pickup" })!
    expect(body).toBe("Your order PG-1 is ready for pickup. - Packaging General")
  })

  it("says 'prepared for pickup' instead of delivery", () => {
    const body = orderStatusSms("processing", { orderNumber: "PG-1", method: "pickup" })!
    expect(body).toContain("prepared for pickup")
    expect(body).not.toContain("delivery")
  })

  it("says 'collected' instead of delivered", () => {
    const body = orderStatusSms("delivered", { orderNumber: "PG-1", method: "pickup" })!
    expect(body).toContain("has been collected")
    expect(body).not.toContain("delivered")
  })

  it("leaves delivery orders' wording unchanged", () => {
    expect(orderStatusSms("processing", { orderNumber: "PG-1" })).toContain("prepared for delivery")
    expect(orderStatusSms("delivered", { orderNumber: "PG-1", method: "delivery" })).toContain(
      "has been delivered"
    )
  })
})

describe("orderStatusSms: courier details (2026-09-24)", () => {
  const courier = {
    name: "Kwame A.",
    vehicle: "Toyota Corolla, GR 1234-24",
    phone: "+233302000000",
    ext: "0163",
  }

  it("names the courier, vehicle and number on the on-its-way message", () => {
    const body = orderStatusSms("shipped", { orderNumber: "PG-2026-036", trackUrl: TRACK, courier })
    expect(body).toBe(
      "Your order PG-2026-036 is on its way! No need to pay for delivery again - it was included in your order total. Courier: Kwame A., Toyota Corolla, GR 1234-24. Call +233302000000 ext 0163. Track: https://app.packaginggeneral.com/t/24.iG3oqsoDWx - Packaging General"
    )
    expect(isGsm7(body!)).toBe(true)
    // Budget: two segments (a concatenated GSM-7 SMS carries 153 per part).
    expect(body!.length).toBeLessThanOrEqual(306)
  })

  it("drops whatever Yango didn't send", () => {
    expect(
      orderStatusSms("shipped", {
        orderNumber: "PG-1",
        courier: { name: null, vehicle: "Motorcycle", phone: null, ext: null },
      })
    ).toBe("Your order PG-1 is on its way! No need to pay for delivery again - it was included in your order total. Courier: Motorcycle. - Packaging General")
    expect(
      orderStatusSms("shipped", {
        orderNumber: "PG-1",
        courier: { name: null, vehicle: null, phone: "+233302000000", ext: null },
      })
    ).toBe("Your order PG-1 is on its way! No need to pay for delivery again - it was included in your order total. Call your courier on +233302000000. - Packaging General")
  })

  it("reads exactly as before without a courier (manual Mark In Transit)", () => {
    expect(orderStatusSms("shipped", { orderNumber: "PG-1", courier: null })).toBe(
      "Your order PG-1 is on its way! No need to pay for delivery again - it was included in your order total. - Packaging General"
    )
  })

  it("never adds courier details to any other message", () => {
    expect(orderStatusSms("delivered", { orderNumber: "PG-1", courier })).not.toContain("Kwame")
    expect(orderStatusSms("processing", { orderNumber: "PG-1", courier })).not.toContain("Kwame")
  })
})

describe("orderStatusSms: delivery already paid (2026-10-08)", () => {
  it("tells the customer not to pay the rider, in the client's wording", () => {
    const body = orderStatusSms("shipped", {
      orderNumber: "PG-2026-034",
      trackUrl: "https://app.packaginggeneral.com/t/34.0aYdO8OiHQ",
    })
    expect(body).toBe(
      "Your order PG-2026-034 is on its way! No need to pay for delivery again - it was included in your order total. Track: https://app.packaginggeneral.com/t/34.0aYdO8OiHQ - Packaging General"
    )
    expect(isGsm7(body!)).toBe(true)
  })

  it("is only on the on-its-way message", () => {
    for (const s of ["processing", "delivered", "canceled"] as const) {
      expect(orderStatusSms(s, { orderNumber: "PG-1" })).not.toContain("pay for delivery")
    }
  })
})

describe("orderStatusSms: live Yango plate (2026-09-25)", () => {
  it("keeps the whole plate once the courier details are read", () => {
    const { customerCourier } = require("../../yango-delivery/courier-details")
    const courier = customerCourier("pickuped", {
      courier_name: "Saderh Solomon",
      transport_type: "motorcycle",
      car_model: "TVS Bike",
      car_number: "М-25-НD416",
    })
    const body = orderStatusSms("shipped", { orderNumber: "PG-2026-001", courier })
    expect(body).toContain("TVS Bike, M-25-HD416")
    expect(isGsm7(body!)).toBe(true)
  })
})

describe("orderStatusSms: refunds (2026-09-28)", () => {
  it("a cancel that refunded names the amount in the one cancellation SMS", () => {
    const body = orderStatusSms("canceled", {
      orderNumber: "PG-2026-024",
      refundAmount: 1234.5,
      currencyCode: "ghs",
    })!
    expect(body).toContain("has been canceled")
    expect(body).toContain("A refund of GHS 1234.50")
    expect(isGsm7(body)).toBe(true)
    expect(body.length).toBeLessThanOrEqual(160)
  })

  it("a cancel with no refund keeps the original wording", () => {
    const body = orderStatusSms("canceled", { orderNumber: "PG-2026-024" })!
    expect(body).toContain("If this wasn't expected")
    expect(body).not.toContain("refund")
  })

  it("Issue Refund: amount + order number, one GSM-7 segment", () => {
    const body = orderStatusSms("refunded", {
      orderNumber: "PG-2026-024",
      refundAmount: 99999.99,
      currencyCode: "ghs",
    })!
    expect(body).toContain("A refund of GHS 99999.99 for order PG-2026-024")
    expect(isGsm7(body)).toBe(true)
    expect(body.length).toBeLessThanOrEqual(160)
  })

  it("refunded with no amount sends nothing rather than a vague message", () => {
    expect(orderStatusSms("refunded", { orderNumber: "PG-2026-024" })).toBeNull()
  })
})
