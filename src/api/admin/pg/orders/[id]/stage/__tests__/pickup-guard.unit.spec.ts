import { checkStageForMethod } from "../pickup-guard"

describe("checkStageForMethod", () => {
  it.each(["ready_for_delivery", "scheduled", "in_transit"] as const)(
    "refuses the delivery stage %s for a pickup order",
    (stage) => {
      const r = checkStageForMethod("pickup", stage)
      expect(r.allowed).toBe(false)
    }
  )

  it("refuses ready_for_pickup for a delivery order", () => {
    expect(checkStageForMethod("delivery", "ready_for_pickup").allowed).toBe(false)
  })

  it.each(["new", "in_progress", "ready_for_pickup", "delivered", "cancelled"] as const)(
    "allows %s for a pickup order",
    (stage) => {
      expect(checkStageForMethod("pickup", stage)).toEqual({ allowed: true })
    }
  )

  it.each(["new", "in_progress", "ready_for_delivery", "scheduled", "in_transit", "delivered", "cancelled"] as const)(
    "allows %s for a delivery order",
    (stage) => {
      expect(checkStageForMethod("delivery", stage)).toEqual({ allowed: true })
    }
  )
})
