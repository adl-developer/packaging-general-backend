import {
  BUSINESS_HOURS_KEY,
  DAY_KEYS,
  DEFAULT_LEGAL,
  LEGAL_PRIVACY_KEY,
  LEGAL_TERMS_KEY,
  defaultBusinessHours,
  readBusinessHours,
  readLegalDoc,
  validateBusinessHours,
  validateLegalDoc,
  type BusinessHours,
} from "../site-content"

const goodHours = (): BusinessHours => {
  const hours = defaultBusinessHours()
  for (const day of DAY_KEYS) {
    if (hours[day].open) {
      hours[day] = { open: true, from: "08:00", to: "17:00" }
    }
  }
  return hours
}

describe("validateLegalDoc", () => {
  it("accepts a dated document with text", () => {
    expect(
      validateLegalDoc({ effective_date: "2026-08-12", body: "## Terms\n\nHello." })
    ).toEqual([])
  })

  it("rejects a missing, malformed or impossible effective_date", () => {
    for (const date of [undefined, "12/08/2026", "2026-13-40"]) {
      const errors = validateLegalDoc({ effective_date: date, body: "x" })
      expect(errors.some((e) => e.field === "effective_date")).toBe(true)
    }
  })

  it("rejects an empty or whitespace body", () => {
    for (const body of [undefined, "", "   \n\t "]) {
      const errors = validateLegalDoc({ effective_date: "2026-01-01", body })
      expect(errors.some((e) => e.field === "body")).toBe(true)
    }
  })

  it("rejects a body over the length ceiling", () => {
    const errors = validateLegalDoc({
      effective_date: "2026-01-01",
      body: "x".repeat(100_001),
    })
    expect(errors.some((e) => e.field === "body")).toBe(true)
  })
})

describe("validateBusinessHours", () => {
  it("accepts the default week once times are filled in", () => {
    expect(validateBusinessHours(goodHours())).toEqual([])
  })

  it("requires times only on open days", () => {
    const hours = goodHours()
    hours.sunday = { open: false, from: "", to: "" }
    expect(validateBusinessHours(hours)).toEqual([])
  })

  it("rejects an open day with missing or malformed times", () => {
    for (const [from, to] of [
      ["", "17:00"],
      ["08:00", ""],
      ["8:00", "17:00"],
      ["08:00", "24:00"],
      ["08:60", "17:00"],
    ] as const) {
      const hours = goodHours()
      hours.monday = { open: true, from, to }
      const errors = validateBusinessHours(hours)
      expect(errors.some((e) => e.field === "monday")).toBe(true)
    }
  })

  it("rejects closing at or before opening", () => {
    for (const [from, to] of [
      ["17:00", "08:00"],
      ["08:00", "08:00"],
    ] as const) {
      const hours = goodHours()
      hours.tuesday = { open: true, from, to }
      const errors = validateBusinessHours(hours)
      expect(errors.some((e) => e.field === "tuesday")).toBe(true)
    }
  })

  it("rejects a week with every day closed", () => {
    const hours = goodHours()
    for (const day of DAY_KEYS) hours[day] = { open: false, from: "", to: "" }
    const errors = validateBusinessHours(hours)
    expect(errors.some((e) => e.field === "business_hours")).toBe(true)
  })

  it("rejects a missing day and non-object input", () => {
    const hours = goodHours() as Partial<BusinessHours>
    delete hours.friday
    expect(validateBusinessHours(hours).some((e) => e.field === "friday")).toBe(
      true
    )
    expect(validateBusinessHours(null).length).toBeGreaterThan(0)
    expect(validateBusinessHours("x").length).toBeGreaterThan(0)
  })
})

describe("readLegalDoc", () => {
  it("returns the canonical default, not customized, when nothing is stored", () => {
    const doc = readLegalDoc(null, "terms")
    expect(doc.customized).toBe(false)
    expect(doc.body).toBe(DEFAULT_LEGAL.terms.body)
    expect(doc.effective_date).toBe(DEFAULT_LEGAL.terms.effective_date)
  })

  it("returns a stored document as customized", () => {
    const doc = readLegalDoc(
      {
        [LEGAL_TERMS_KEY]: {
          effective_date: "2026-08-12",
          body: "## New terms\n\nUpdated.",
        },
      },
      "terms"
    )
    expect(doc).toEqual({
      effective_date: "2026-08-12",
      body: "## New terms\n\nUpdated.",
      customized: true,
    })
  })

  it("ignores a malformed stored document WHOLE", () => {
    for (const stored of [
      "not an object",
      { effective_date: "2026-08-12" }, // no body
      { effective_date: "12/08/2026", body: "x" }, // bad date
      { effective_date: "2026-08-12", body: "   " }, // blank body
    ]) {
      const doc = readLegalDoc({ [LEGAL_PRIVACY_KEY]: stored }, "privacy")
      expect(doc.customized).toBe(false)
      expect(doc.body).toBe(DEFAULT_LEGAL.privacy.body)
    }
  })

  it("keys terms and privacy independently", () => {
    const metadata = {
      [LEGAL_TERMS_KEY]: { effective_date: "2026-08-12", body: "custom terms" },
    }
    expect(readLegalDoc(metadata, "terms").customized).toBe(true)
    expect(readLegalDoc(metadata, "privacy").customized).toBe(false)
  })
})

describe("defaultBusinessHours", () => {
  it("mirrors the storefront footer's static hours so the editor is prefilled", () => {
    // storefront/src/components/layout/site-footer.tsx STATIC_HOURS_LINES:
    // "Mon - Fri: 8:00 AM - 6:00 PM (GMT)" / "Sat: 9:00 AM - 2:00 PM (GMT)".
    const hours = defaultBusinessHours()
    for (const day of ["monday", "tuesday", "wednesday", "thursday", "friday"] as const) {
      expect(hours[day]).toEqual({ open: true, from: "08:00", to: "18:00" })
    }
    expect(hours.saturday).toEqual({ open: true, from: "09:00", to: "14:00" })
    expect(hours.sunday).toEqual({ open: false, from: "", to: "" })
  })

  it("is valid as-is, so the operator can save without editing", () => {
    expect(validateBusinessHours(defaultBusinessHours())).toEqual([])
  })
})

describe("readBusinessHours", () => {
  it("is unconfigured when nothing is stored, but prefilled with the default week", () => {
    const stored = readBusinessHours(null)
    expect(stored.configured).toBe(false)
    expect(stored.hours).toEqual(defaultBusinessHours())
    expect(stored.hours.sunday.open).toBe(false)
    expect(stored.hours.monday).toEqual({ open: true, from: "08:00", to: "18:00" })
  })

  it("returns stored hours as configured", () => {
    const hours = goodHours()
    const stored = readBusinessHours({ [BUSINESS_HOURS_KEY]: hours })
    expect(stored.configured).toBe(true)
    expect(stored.hours.monday).toEqual({ open: true, from: "08:00", to: "17:00" })
    expect(stored.hours.sunday.open).toBe(false)
  })

  it("falls back WHOLE when the stored value does not validate", () => {
    const hours = goodHours()
    hours.monday = { open: true, from: "25:00", to: "17:00" }
    const stored = readBusinessHours({ [BUSINESS_HOURS_KEY]: hours })
    expect(stored.configured).toBe(false)
  })
})
