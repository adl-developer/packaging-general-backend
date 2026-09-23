import { currentStepFor } from "../current-step"

const at = "2026-09-23T08:00:00Z"

describe("currentStepFor — tracking step from fulfillments", () => {
  it("is Received with no fulfillment", () => {
    expect(currentStepFor([])).toBe(0)
    expect(currentStepFor(null)).toBe(0)
  })
  it("is In Production once a fulfillment exists", () => {
    expect(currentStepFor([{}])).toBe(1)
  })
  it("is Ready/out for delivery once shipped", () => {
    expect(currentStepFor([{ shipped_at: at }])).toBe(2)
  })
  it("is Delivered only when every live fulfillment is delivered", () => {
    expect(currentStepFor([{ shipped_at: at, delivered_at: at }])).toBe(3)
    expect(currentStepFor([{ delivered_at: at }, { shipped_at: at }])).toBe(2)
  })
  it("ignores cancelled fulfillments", () => {
    expect(currentStepFor([{ canceled_at: at }])).toBe(0)
    expect(currentStepFor([{ canceled_at: at }, { delivered_at: at }])).toBe(3)
  })
  it("pickup: ready comes from the ops stage, collected from delivered_at", () => {
    expect(currentStepFor([{}], "pickup", "in_progress")).toBe(1)
    expect(currentStepFor([{}], "pickup", "ready_for_pickup")).toBe(2)
    expect(currentStepFor([{ delivered_at: at }], "pickup", "delivered")).toBe(3)
  })
})
