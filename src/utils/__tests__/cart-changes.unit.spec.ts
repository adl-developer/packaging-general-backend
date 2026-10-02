import { planCartChanges, CART_WEIGHT_SEEN_KEY } from "../cart-changes"

const base = new Map([["v1", 50], ["v2", 20]])
const weights = new Map([["v1", 1200], ["v2", 300]])
const noTiers = new Map<string, never[]>()

const line = (over: Record<string, unknown> = {}) => ({
  id: "li_1",
  variant_id: "v1",
  product_id: "p1",
  quantity: 2,
  unit_price: 50,
  metadata: { [CART_WEIGHT_SEEN_KEY]: 1200 } as Record<string, unknown>,
  ...over,
})

describe("planCartChanges (cart notice, 2026-10-02)", () => {
  it("reports nothing when price and weight match what the line holds", () => {
    const plan = planCartChanges([line()], noTiers, base, weights)
    expect(plan).toEqual({ priceChanged: false, weightChanged: false, weightStamps: [] })
  })

  it("flags a price change on an ordinary line", () => {
    const plan = planCartChanges([line({ unit_price: 45 })], noTiers, base, weights)
    expect(plan.priceChanged).toBe(true)
  })

  it("compares a tiered line against its TIER price, not the base", () => {
    const tiers = new Map([
      ["p1", [{ minQuantity: 1, maxQuantity: null, priceMultiplier: 0.8, label: "Bulk" }]],
    ])
    // base 50 × 0.8 = 40: a line at 40 is current, a line at 50 is stale.
    expect(planCartChanges([line({ unit_price: 40 })], tiers as never, base, weights).priceChanged).toBe(false)
    expect(planCartChanges([line({ unit_price: 50 })], tiers as never, base, weights).priceChanged).toBe(true)
  })

  it("flags a weight change against the weight recorded on the line", () => {
    const plan = planCartChanges([line({ metadata: { [CART_WEIGHT_SEEN_KEY]: 1000 } })], noTiers, base, weights)
    expect(plan.weightChanged).toBe(true)
    expect(plan.weightStamps).toEqual([{ itemId: "li_1", weight: 1200 }])
  })

  it("records a missing weight silently: a first look is not a change", () => {
    const plan = planCartChanges([line({ metadata: {} })], noTiers, base, weights)
    expect(plan.weightChanged).toBe(false)
    expect(plan.weightStamps).toEqual([{ itemId: "li_1", weight: 1200 }])
  })

  it("never treats the platform fee line as a product", () => {
    const fee = line({ id: "fee", variant_id: null, product_id: null, unit_price: 9, metadata: { pg_platform_fee: true } })
    expect(planCartChanges([fee], noTiers, base, weights)).toEqual({
      priceChanged: false,
      weightChanged: false,
      weightStamps: [],
    })
  })

  it("skips a line whose variant price or weight cannot be read (fail toward no notice)", () => {
    const orphan = line({ variant_id: "gone", unit_price: 1, metadata: { [CART_WEIGHT_SEEN_KEY]: 5 } })
    expect(planCartChanges([orphan], noTiers, base, weights)).toEqual({
      priceChanged: false,
      weightChanged: false,
      weightStamps: [],
    })
  })

  it("ignores sub-pesewa float noise in stored prices", () => {
    expect(planCartChanges([line({ unit_price: 50.0000001 })], noTiers, base, weights).priceChanged).toBe(false)
  })
})
