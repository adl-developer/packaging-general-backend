import { diffAlerts, type AlertRow } from "../stock-alert-diff"

const row = (over: Partial<AlertRow> = {}): AlertRow => ({
  inventoryItemId: "iitem_1",
  productTitle: "Standard Shipping Carton",
  variantTitle: "Small",
  sku: "RSC-S",
  available: 50,
  threshold: 100,
  alertedAt: null,
  ...over,
})

describe("diffAlerts", () => {
  it("reports a variant that has newly fallen to or below its threshold", () => {
    const { crossed, recovered } = diffAlerts([row()])
    expect(crossed).toHaveLength(1)
    expect(recovered).toHaveLength(0)
  })

  it("does not re-report a variant already alerted", () => {
    const { crossed } = diffAlerts([row({ alertedAt: "2026-07-29T10:00:00.000Z" })])
    expect(crossed).toHaveLength(0)
  })

  it("treats exactly at the threshold as in alert", () => {
    const { crossed } = diffAlerts([row({ available: 100, threshold: 100 })])
    expect(crossed).toHaveLength(1)
  })

  it("reports recovery when stock rises back above the threshold", () => {
    const { crossed, recovered } = diffAlerts([
      row({ available: 500, alertedAt: "2026-07-29T10:00:00.000Z" }),
    ])
    expect(crossed).toHaveLength(0)
    expect(recovered).toHaveLength(1)
  })

  it("stays silent for healthy stock that was never alerted", () => {
    const { crossed, recovered } = diffAlerts([row({ available: 500 })])
    expect(crossed).toHaveLength(0)
    expect(recovered).toHaveLength(0)
  })

  it("handles a mixed batch", () => {
    const { crossed, recovered } = diffAlerts([
      row({ inventoryItemId: "a", available: 10 }),
      row({ inventoryItemId: "b", available: 900, alertedAt: "2026-07-29T10:00:00.000Z" }),
      row({ inventoryItemId: "c", available: 900 }),
    ])
    expect(crossed.map((r) => r.inventoryItemId)).toEqual(["a"])
    expect(recovered.map((r) => r.inventoryItemId)).toEqual(["b"])
  })
})
