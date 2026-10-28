import {
  NO_PLATFORM_FEE,
  PLATFORM_FEE_ITEM_FLAG,
  PLATFORM_FEE_KEY,
  computePlatformFee,
  isPlatformFeeConfigured,
  isPlatformFeeLine,
  goodsDiscountTotal,
  platformFeeBase,
  readPlatformFee,
  validatePlatformFee,
} from "../platform-fee"

describe("validatePlatformFee", () => {
  it("accepts the zero (disabled) fee", () => {
    expect(validatePlatformFee(NO_PLATFORM_FEE)).toEqual([])
  })

  it("accepts a percentage-only fee", () => {
    expect(validatePlatformFee({ percent: 2.5, fixed: 0 })).toEqual([])
  })

  it("accepts a fixed-only fee", () => {
    expect(validatePlatformFee({ percent: 0, fixed: 5 })).toEqual([])
  })

  it.each(["percent", "fixed"] as const)("rejects a negative %s", (f) => {
    const errors = validatePlatformFee({ percent: 1, fixed: 1, [f]: -1 })
    expect(errors.map((e) => e.field)).toContain(f)
  })

  it.each(["percent", "fixed"] as const)("rejects a non-numeric %s", (f) => {
    const errors = validatePlatformFee({ percent: 1, fixed: 1, [f]: NaN })
    expect(errors.map((e) => e.field)).toContain(f)
  })

  it.each(["percent", "fixed"] as const)("rejects a missing %s", (f) => {
    const input: Record<string, number> = { percent: 1, fixed: 1 }
    delete input[f]
    const errors = validatePlatformFee(input)
    expect(errors.map((e) => e.field)).toContain(f)
  })

  it("rejects more than two decimals", () => {
    expect(
      validatePlatformFee({ percent: 2.555, fixed: 0 }).map((e) => e.field)
    ).toContain("percent")
  })

  it("rejects a percentage over 100", () => {
    expect(
      validatePlatformFee({ percent: 101, fixed: 0 }).map((e) => e.field)
    ).toContain("percent")
  })

  // A four-figure "fee" is nearly always a pesewa figure typed as cedis.
  it("rejects an implausibly large fixed amount", () => {
    expect(
      validatePlatformFee({ percent: 0, fixed: 10_001 }).map((e) => e.field)
    ).toContain("fixed")
  })
})

describe("readPlatformFee", () => {
  it("returns zero for a store that has never configured one", () => {
    expect(readPlatformFee(null)).toEqual(NO_PLATFORM_FEE)
    expect(readPlatformFee({})).toEqual(NO_PLATFORM_FEE)
  })

  it("reads a stored fee", () => {
    expect(
      readPlatformFee({ [PLATFORM_FEE_KEY]: { percent: 2.5, fixed: 5 } })
    ).toEqual({ percent: 2.5, fixed: 5 })
  })

  it("reads numeric strings, which is how metadata round-trips", () => {
    expect(
      readPlatformFee({ [PLATFORM_FEE_KEY]: { percent: "2.5", fixed: "5" } })
    ).toEqual({ percent: 2.5, fixed: 5 })
  })

  // ⚠ The whole point: a half-read fee would charge a figure nobody set.
  it("discards a partially-malformed fee WHOLE rather than merging it", () => {
    expect(
      readPlatformFee({ [PLATFORM_FEE_KEY]: { percent: 2.5, fixed: "abc" } })
    ).toEqual(NO_PLATFORM_FEE)
  })

  it("discards a negative or out-of-range stored fee", () => {
    expect(
      readPlatformFee({ [PLATFORM_FEE_KEY]: { percent: -1, fixed: 0 } })
    ).toEqual(NO_PLATFORM_FEE)
    expect(
      readPlatformFee({ [PLATFORM_FEE_KEY]: { percent: 500, fixed: 0 } })
    ).toEqual(NO_PLATFORM_FEE)
  })

  it("ignores a non-object value", () => {
    expect(readPlatformFee({ [PLATFORM_FEE_KEY]: "5%" })).toEqual(
      NO_PLATFORM_FEE
    )
  })
})

describe("isPlatformFeeConfigured", () => {
  it("is false only when BOTH components are zero", () => {
    expect(isPlatformFeeConfigured({ percent: 0, fixed: 0 })).toBe(false)
    expect(isPlatformFeeConfigured({ percent: 0, fixed: 5 })).toBe(true)
    expect(isPlatformFeeConfigured({ percent: 1, fixed: 0 })).toBe(true)
  })
})

describe("isPlatformFeeLine", () => {
  it("recognises the flag", () => {
    expect(isPlatformFeeLine({ metadata: { [PLATFORM_FEE_ITEM_FLAG]: true } })).toBe(
      true
    )
  })

  it("tolerates the stringified flag metadata can round-trip as", () => {
    expect(
      isPlatformFeeLine({ metadata: { [PLATFORM_FEE_ITEM_FLAG]: "true" } })
    ).toBe(true)
  })

  it("is false for ordinary product lines", () => {
    expect(isPlatformFeeLine({ metadata: null })).toBe(false)
    expect(isPlatformFeeLine({})).toBe(false)
    expect(isPlatformFeeLine({ metadata: { notes: "handle with care" } })).toBe(
      false
    )
  })
})

describe("goodsDiscountTotal", () => {
  it("is the whole discount when nothing came off delivery", () => {
    expect(goodsDiscountTotal(50)).toBe(50)
    expect(goodsDiscountTotal(50, 0)).toBe(50)
    expect(goodsDiscountTotal("50", null)).toBe(50)
  })

  // A free-shipping code takes delivery to 0. Delivery is not in the fee
  // base, so its discount must not come off the goods either (2026-10-28).
  it("leaves out the part that came off delivery", () => {
    expect(goodsDiscountTotal(23, 23)).toBe(0)
    expect(goodsDiscountTotal(73.4, 23.4)).toBe(50)
  })

  it("is 0 for a cart with no discount, never negative", () => {
    expect(goodsDiscountTotal(null, null)).toBe(0)
    expect(goodsDiscountTotal(undefined)).toBe(0)
    expect(goodsDiscountTotal(10, 12)).toBe(0)
  })
})

describe("platformFeeBase", () => {
  const goods = [
    { unit_price: 100, quantity: 2 },
    { unit_price: 50, quantity: 1 },
  ]

  it("sums goods lines", () => {
    expect(platformFeeBase(goods)).toBe(250)
  })

  it("subtracts the discount", () => {
    expect(platformFeeBase(goods, 50)).toBe(200)
  })

  // ⚠ Without this the fee compounds: every sync would charge a fee on the
  // fee the previous sync added.
  it("EXCLUDES an existing fee line from its own base", () => {
    const withFee = [
      ...goods,
      {
        unit_price: 12.5,
        quantity: 1,
        metadata: { [PLATFORM_FEE_ITEM_FLAG]: true },
      },
    ]
    expect(platformFeeBase(withFee)).toBe(250)
  })

  it("floors at zero when a discount exceeds the goods total", () => {
    expect(platformFeeBase(goods, 400)).toBe(0)
  })

  it("is zero for an empty cart", () => {
    expect(platformFeeBase([])).toBe(0)
  })

  it("tolerates missing quantities and prices", () => {
    expect(platformFeeBase([{ unit_price: null, quantity: 2 }])).toBe(0)
    expect(platformFeeBase([{ unit_price: "100", quantity: "2" }])).toBe(200)
  })
})

describe("computePlatformFee", () => {
  it("is zero when no fee is configured", () => {
    expect(computePlatformFee(1000, NO_PLATFORM_FEE)).toBe(0)
  })

  it("charges the percentage", () => {
    expect(computePlatformFee(200, { percent: 2.5, fixed: 0 })).toBe(5)
  })

  it("charges percentage AND fixed together", () => {
    expect(computePlatformFee(200, { percent: 2.5, fixed: 3 })).toBe(8)
  })

  // The same class of bug the Paystack rounding patch exists for: an unrounded
  // amount reaches the payment provider and is rejected as a non-integer.
  it("rounds to the pesewa", () => {
    expect(computePlatformFee(33.33, { percent: 2.5, fixed: 0 })).toBe(0.83)
    // 1234.56 × 1.75% = 21.6048, +0.01 = 21.6148 → 21.61
    expect(computePlatformFee(1234.56, { percent: 1.75, fixed: 0.01 })).toBe(
      21.61
    )
  })

  // ⚠ A fixed fee standing alone on an empty cart would let someone check out
  // having bought nothing.
  it("is zero on an empty base even with a fixed fee configured", () => {
    expect(computePlatformFee(0, { percent: 0, fixed: 5 })).toBe(0)
    expect(computePlatformFee(-10, { percent: 0, fixed: 5 })).toBe(0)
  })
})
