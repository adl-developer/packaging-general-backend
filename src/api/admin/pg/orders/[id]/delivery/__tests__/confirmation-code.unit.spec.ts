import { confirmationStop } from "../confirmation-code"

describe("confirmationStop", () => {
  it("is null before a courier is assigned: nobody to hand a code to", () => {
    for (const s of ["new", "estimating", "ready_for_approval", "accepted", "performer_lookup", "performer_draft"]) {
      expect(confirmationStop(s)).toBeNull()
    }
  })

  it("is the pickup stop from courier assignment until the parcel is collected", () => {
    for (const s of ["performer_found", "pickup_arrived", "ready_for_pickup_confirmation"]) {
      expect(confirmationStop(s)).toBe("pickup")
    }
  })

  it("is the delivery stop once the courier has the parcel", () => {
    for (const s of ["pickuped", "delivery_arrived", "ready_for_delivery_confirmation", "pay_waiting"]) {
      expect(confirmationStop(s)).toBe("delivery")
    }
  })

  it("is the return stop while the parcel comes back", () => {
    for (const s of ["returning", "return_arrived", "ready_for_return_confirmation"]) {
      expect(confirmationStop(s)).toBe("return")
    }
  })

  it("is null once the claim is finished or dead", () => {
    for (const s of ["delivered", "delivered_finish", "returned", "returned_finish", "cancelled", "cancelled_by_taxi", "failed", "performer_not_found", "estimating_failed"]) {
      expect(confirmationStop(s)).toBeNull()
    }
  })

  it("is null for a missing or unknown status", () => {
    expect(confirmationStop(null)).toBeNull()
    expect(confirmationStop(undefined)).toBeNull()
    expect(confirmationStop("something_new")).toBeNull()
  })
})
