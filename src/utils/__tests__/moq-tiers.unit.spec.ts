import {
  parseMoqTiers,
  planTierRepricing,
  tierFor,
  tierLabel,
  tieredUnitPrice,
  type MoqTier,
  type TierableLine,
} from "../moq-tiers"

// The Figma reference tiers (3833:14081): 50-199 ×1.2, 200-499 ×1.0,
// 500-999 ×0.9, 1000+ ×0.8.
const TIERS: MoqTier[] = [
  { minQuantity: 50, maxQuantity: 199, priceMultiplier: 1.2, label: "50-199 units" },
  { minQuantity: 200, maxQuantity: 499, priceMultiplier: 1, label: "200-499 units" },
  { minQuantity: 500, maxQuantity: 999, priceMultiplier: 0.9, label: "500-999 units" },
  { minQuantity: 1000, maxQuantity: null, priceMultiplier: 0.8, label: "1000+ units" },
]

describe("parseMoqTiers", () => {
  it("returns [] for anything that is not an array", () => {
    expect(parseMoqTiers(undefined)).toEqual([])
    expect(parseMoqTiers(null)).toEqual([])
    expect(parseMoqTiers("tiers")).toEqual([])
    expect(parseMoqTiers({ minQuantity: 1 })).toEqual([])
  })

  it("round-trips a well-formed tier list", () => {
    expect(parseMoqTiers(TIERS)).toEqual(TIERS)
  })

  it("sorts tiers ascending by minQuantity", () => {
    const shuffled = [TIERS[2], TIERS[0], TIERS[3], TIERS[1]]
    expect(parseMoqTiers(shuffled)).toEqual(TIERS)
  })

  it("coerces numeric strings, as metadata JSON may hold them", () => {
    const parsed = parseMoqTiers([
      { minQuantity: "50", maxQuantity: "199", priceMultiplier: "0.9", label: "x" },
    ])
    expect(parsed).toEqual([
      { minQuantity: 50, maxQuantity: 199, priceMultiplier: 0.9, label: "x" },
    ])
  })

  it("treats a missing or empty maxQuantity as open-ended", () => {
    const parsed = parseMoqTiers([
      { minQuantity: 100, priceMultiplier: 0.9, label: "100+" },
      { minQuantity: 500, maxQuantity: null, priceMultiplier: 0.8, label: "500+" },
    ])
    expect(parsed.map((t) => t.maxQuantity)).toEqual([null, null])
  })

  // Metadata is untrusted at read time — older writers, hand edits, or a
  // future shape change must degrade to "no tier" (base price), never NaN.
  it("drops entries with a non-positive or non-numeric multiplier", () => {
    expect(
      parseMoqTiers([
        { minQuantity: 10, maxQuantity: null, priceMultiplier: 0, label: "a" },
        { minQuantity: 20, maxQuantity: null, priceMultiplier: -1, label: "b" },
        { minQuantity: 30, maxQuantity: null, priceMultiplier: "abc", label: "c" },
      ])
    ).toEqual([])
  })

  it("drops entries whose bracket is malformed", () => {
    expect(
      parseMoqTiers([
        { minQuantity: 0, maxQuantity: null, priceMultiplier: 1, label: "a" },
        { minQuantity: 5.5, maxQuantity: null, priceMultiplier: 1, label: "b" },
        { minQuantity: 100, maxQuantity: 50, priceMultiplier: 1, label: "c" },
        "not-an-object",
      ])
    ).toEqual([])
  })

  it("generates a label when none is stored", () => {
    const parsed = parseMoqTiers([
      { minQuantity: 50, maxQuantity: 199, priceMultiplier: 1.2 },
      { minQuantity: 1000, maxQuantity: null, priceMultiplier: 0.8, label: "  " },
    ])
    expect(parsed.map((t) => t.label)).toEqual(["50-199 units", "1000+ units"])
  })
})

describe("tierFor", () => {
  it("returns null below the first tier — the base price applies", () => {
    expect(tierFor(TIERS, 49)).toBeNull()
    expect(tierFor(TIERS, 1)).toBeNull()
  })

  it("matches quantities inside a closed bracket, inclusive at both ends", () => {
    expect(tierFor(TIERS, 50)?.label).toBe("50-199 units")
    expect(tierFor(TIERS, 199)?.label).toBe("50-199 units")
    expect(tierFor(TIERS, 200)?.label).toBe("200-499 units")
  })

  it("matches any quantity at or above an open-ended tier's minimum", () => {
    expect(tierFor(TIERS, 1000)?.label).toBe("1000+ units")
    expect(tierFor(TIERS, 250000)?.label).toBe("1000+ units")
  })

  // Validation forbids gaps' overlaps but not gaps themselves; a quantity in a
  // gap simply pays the base price.
  it("returns null inside a gap between tiers", () => {
    const gappy: MoqTier[] = [
      { minQuantity: 10, maxQuantity: 19, priceMultiplier: 0.9, label: "a" },
      { minQuantity: 50, maxQuantity: null, priceMultiplier: 0.8, label: "b" },
    ]
    expect(tierFor(gappy, 30)).toBeNull()
  })

  it("returns null for a zero or negative quantity", () => {
    expect(tierFor(TIERS, 0)).toBeNull()
    expect(tierFor(TIERS, -5)).toBeNull()
  })
})

describe("tieredUnitPrice", () => {
  it("returns the base price when no tier matches", () => {
    expect(tieredUnitPrice(4.5, TIERS, 10)).toBe(4.5)
    expect(tieredUnitPrice(4.5, [], 500)).toBe(4.5)
  })

  it("applies the matching tier's multiplier", () => {
    expect(tieredUnitPrice(10, TIERS, 500)).toBe(9)
    expect(tieredUnitPrice(10, TIERS, 1500)).toBe(8)
    expect(tieredUnitPrice(10, TIERS, 60)).toBe(12)
  })

  // GHS has two decimal places and Paystack multiplies by 100 — a price like
  // 4.827 would reach Paystack as a float and get rejected (see the rounding
  // patch in scripts/patch-paystack-rounding.mjs). Round half up to 2dp.
  it("rounds to two decimal places", () => {
    expect(tieredUnitPrice(5.365, TIERS, 500)).toBe(4.83)
    expect(tieredUnitPrice(0.99, TIERS, 1000)).toBe(0.79)
  })
})

describe("planTierRepricing", () => {
  const tiersByProduct = new Map([["prod_boxes", TIERS]])
  const baseByVariant = new Map([["var_small", 10]])

  const line = (over: Partial<TierableLine> = {}): TierableLine => ({
    id: "li_1",
    variant_id: "var_small",
    product_id: "prod_boxes",
    quantity: 500,
    unit_price: 10,
    metadata: null,
    ...over,
  })

  it("reprices a line whose quantity lands in a tier", () => {
    expect(planTierRepricing([line()], tiersByProduct, baseByVariant)).toEqual([
      { itemId: "li_1", unitPrice: 9, tiered: true },
    ])
  })

  it("writes nothing when the line already carries the tier price", () => {
    expect(
      planTierRepricing([line({ unit_price: 9 })], tiersByProduct, baseByVariant)
    ).toEqual([])
  })

  it("never touches a product without tiers, even if its price is odd", () => {
    const plan = planTierRepricing(
      [line({ product_id: "prod_plain", unit_price: 7.77 })],
      tiersByProduct,
      baseByVariant
    )
    expect(plan).toEqual([])
  })

  it("skips service lines: no variant, or the platform-fee flag", () => {
    const plan = planTierRepricing(
      [
        line({ id: "li_fee", variant_id: null, unit_price: 3 }),
        line({ id: "li_flagged", metadata: { pg_platform_fee: true } }),
      ],
      tiersByProduct,
      baseByVariant
    )
    expect(plan).toEqual([])
  })

  // Fail toward charging the CURRENT price: a variant whose base price can't
  // be resolved must be left alone, not zeroed or guessed.
  it("skips a line whose base price is unknown", () => {
    expect(
      planTierRepricing([line({ variant_id: "var_ghost" })], tiersByProduct, baseByVariant)
    ).toEqual([])
  })

  it("resets to base price when the quantity drops below every tier", () => {
    const plan = planTierRepricing(
      [line({ quantity: 10, unit_price: 9, metadata: { pg_moq_tiered: true } })],
      tiersByProduct,
      baseByVariant
    )
    expect(plan).toEqual([{ itemId: "li_1", unitPrice: 10, tiered: false }])
  })

  // The admin removed the product's tiers while a tier-priced line sat in a
  // cart. The line is flagged as ours, so it is walked back to base.
  it("resets a previously-tiered line when the product no longer has tiers", () => {
    const plan = planTierRepricing(
      [line({ unit_price: 9, metadata: { pg_moq_tiered: true } })],
      new Map(),
      baseByVariant
    )
    expect(plan).toEqual([{ itemId: "li_1", unitPrice: 10, tiered: false }])
  })

  it("handles string quantities and prices, as query results may hold them", () => {
    const plan = planTierRepricing(
      [line({ quantity: "1000", unit_price: "10" })],
      tiersByProduct,
      baseByVariant
    )
    expect(plan).toEqual([{ itemId: "li_1", unitPrice: 8, tiered: true }])
  })
})

describe("tierLabel", () => {
  it("renders a closed bracket as a range", () => {
    expect(tierLabel({ minQuantity: 50, maxQuantity: 199 })).toBe("50-199 units")
  })

  it("renders an open bracket with a plus", () => {
    expect(tierLabel({ minQuantity: 1000, maxQuantity: null })).toBe("1000+ units")
  })
})
