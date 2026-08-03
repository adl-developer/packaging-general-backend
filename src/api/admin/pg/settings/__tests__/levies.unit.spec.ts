import {
  STATUTORY_LEVIES,
  effectiveRate,
  readLevies,
  reconcile,
  validateLevies,
} from "../levies"

describe("effectiveRate", () => {
  it("sums the three levies — Act 1151 has no cascading", () => {
    expect(effectiveRate(STATUTORY_LEVIES)).toBe(20)
  })

  // Float noise in a charged rate reaches Paystack, which is the bug the
  // amount-rounding patch already exists for. Don't create a second source.
  it("rounds away floating-point noise", () => {
    expect(effectiveRate({ vat: 7.35, nhil: 2.4, getfund: 0.25 })).toBe(10)
  })
})

describe("validateLevies", () => {
  it("accepts the statutory split", () => {
    expect(validateLevies(STATUTORY_LEVIES)).toEqual([])
  })

  it("accepts a zero component as long as something is charged", () => {
    expect(validateLevies({ vat: 20, nhil: 0, getfund: 0 })).toEqual([])
  })

  it.each(["vat", "nhil", "getfund"] as const)("rejects a negative %s", (f) => {
    const errors = validateLevies({ ...STATUTORY_LEVIES, [f]: -1 })
    expect(errors.map((e) => e.field)).toContain(f)
  })

  it.each(["vat", "nhil", "getfund"] as const)(
    "rejects a non-numeric %s",
    (f) => {
      const errors = validateLevies({ ...STATUTORY_LEVIES, [f]: NaN })
      expect(errors.map((e) => e.field)).toContain(f)
    }
  )

  it("rejects more than two decimal places", () => {
    expect(
      validateLevies({ ...STATUTORY_LEVIES, vat: 15.005 }).map((e) => e.field)
    ).toContain("vat")
  })

  it("rejects a total above 100%", () => {
    expect(
      validateLevies({ vat: 90, nhil: 10, getfund: 5 }).map((e) => e.field)
    ).toContain("total")
  })

  // All-zero would silently stop charging tax on every order — never an
  // accident worth honouring.
  it("rejects all three at zero", () => {
    const errors = validateLevies({ vat: 0, nhil: 0, getfund: 0 })
    expect(errors.map((e) => e.field)).toContain("total")
  })

  it("reports a bad component before checking the total", () => {
    // A NaN would make the total NaN; the operator should be told which field
    // is wrong, not handed a nonsense total.
    const errors = validateLevies({ vat: NaN, nhil: 2.5, getfund: 2.5 })
    expect(errors.every((e) => e.field !== "total")).toBe(true)
  })
})

describe("readLevies", () => {
  it("falls back to the statutory split when nothing is stored", () => {
    expect(readLevies(null)).toEqual(STATUTORY_LEVIES)
    expect(readLevies({})).toEqual(STATUTORY_LEVIES)
  })

  it("reads a stored split", () => {
    expect(readLevies({ levies: { vat: 16, nhil: 2, getfund: 2 } })).toEqual({
      vat: 16,
      nhil: 2,
      getfund: 2,
    })
  })

  // A half-read split would itemise to something that doesn't sum to the
  // charged rate — the exact failure this module exists to prevent.
  it("ignores a PARTIAL split whole, rather than merging it", () => {
    expect(readLevies({ levies: { vat: 16 } })).toEqual(STATUTORY_LEVIES)
  })

  it("ignores a malformed split", () => {
    expect(readLevies({ levies: "20%" })).toEqual(STATUTORY_LEVIES)
    expect(readLevies({ levies: { vat: -1, nhil: 2, getfund: 2 } })).toEqual(
      STATUTORY_LEVIES
    )
  })
})

describe("reconcile", () => {
  it("passes when the split sums to the charged rate", () => {
    expect(reconcile(20, STATUTORY_LEVIES)).toEqual({ ok: true })
  })

  // The live case: the Ghana region was seeded at the pre-Act-1151 cascading
  // rate and carries no stored split, so it CHARGES 21.9 while itemising 20.
  it("flags the live 21.9% region against a 20-point split", () => {
    expect(reconcile(21.9, STATUTORY_LEVIES)).toEqual({
      ok: false,
      chargedRate: 21.9,
      levyTotal: 20,
    })
  })

  it("tolerates float noise on the charged rate", () => {
    expect(reconcile(20.000000001, STATUTORY_LEVIES)).toEqual({ ok: true })
  })
})
