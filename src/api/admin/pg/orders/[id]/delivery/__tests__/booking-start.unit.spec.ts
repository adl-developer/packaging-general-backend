import { decideBookingStart, manifestLines } from "../yango-booking"

const newId = () => "NEW-ID"

describe("decideBookingStart", () => {
  it("creates with a fresh id when nothing is stored", () => {
    expect(decideBookingStart({}, newId)).toEqual({
      mode: "create",
      requestId: "NEW-ID",
    })
  })

  it("reuses the stored request_id only when create never returned a claim", () => {
    expect(
      decideBookingStart({ yango_request_id: "REQ-1", yango_claim_id: null }, newId)
    ).toEqual({ mode: "create", requestId: "REQ-1" })
  })

  it("mints a NEW id after a terminal claim (the poisoned-order fix)", () => {
    for (const status of ["estimating_failed", "cancelled", "failed", "performer_not_found"]) {
      expect(
        decideBookingStart(
          { yango_request_id: "REQ-1", yango_claim_id: "CLAIM-1", yango_status: status },
          newId
        )
      ).toEqual({ mode: "create", requestId: "NEW-ID" })
    }
  })

  it("resumes a claim that exists but was never accepted (partial-failure recovery)", () => {
    for (const status of ["new", "estimating", "ready_for_approval"]) {
      expect(
        decideBookingStart(
          { yango_request_id: "REQ-1", yango_claim_id: "CLAIM-1", yango_status: status },
          newId
        )
      ).toEqual({ mode: "resume", claimId: "CLAIM-1" })
    }
  })

  it("refuses when a live claim is already accepted", () => {
    expect(
      decideBookingStart(
        { yango_claim_id: "CLAIM-1", yango_status: "accepted" },
        newId
      )
    ).toEqual({ mode: "booked", claimId: "CLAIM-1" })
    expect(
      decideBookingStart(
        { yango_claim_id: "CLAIM-1", yango_status: "performer_lookup", booked_at: new Date() },
        newId
      )
    ).toEqual({ mode: "booked", claimId: "CLAIM-1" })
  })
})

describe("manifestLines", () => {
  it("reads quantity and price from items.detail, not items.quantity", () => {
    expect(
      manifestLines([
        {
          title: "RSC Carton",
          product_title: "RSC Cartons",
          unit_price: 5.5,
          detail: { quantity: 800, unit_price: 5.25 },
          metadata: {},
        },
      ])
    ).toEqual([
      { title: "RSC Cartons", quantity: 800, unit_price: 5.25, weight_grams: null },
    ])
  })

  it("drops the platform-fee line — a charge is not a box", () => {
    const lines = manifestLines([
      { title: "Pizza Box", detail: { quantity: 30 }, unit_price: 5.5, metadata: {} },
      {
        title: "Platform fee",
        detail: { quantity: 1 },
        unit_price: 12,
        metadata: { pg_platform_fee: true },
      },
    ])
    expect(lines).toHaveLength(1)
    expect(lines[0].title).toBe("Pizza Box")
  })

  it("drops zero-quantity lines and tolerates nulls", () => {
    expect(
      manifestLines([null, { title: "x", detail: { quantity: 0 } }, undefined])
    ).toEqual([])
    expect(manifestLines(null)).toEqual([])
  })
})
