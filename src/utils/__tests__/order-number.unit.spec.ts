import {
  formatOrderNumber,
  generateOrderCode,
  isOrderCode,
  legacyOrderNumber,
  parseLegacyOrderNumber,
  parseOrderCode,
} from "../order-number"

describe("order numbers (2026-10-06)", () => {
  it("generates PG-ORD codes from the unambiguous alphabet", () => {
    for (let i = 0; i < 500; i++) {
      const code = generateOrderCode()
      expect(isOrderCode(code)).toBe(true)
      expect(code.slice(7)).not.toMatch(/[ILOU]/)
    }
  })

  it("formats the stored code, else the legacy number", () => {
    expect(
      formatOrderNumber({ display_id: 19, created_at: "2026-09-01", custom_display_id: "PG-ORD-7K2M9Q" })
    ).toBe("PG-ORD-7K2M9Q")
    // An old stamped "PG-2026-019" is not a code: re-derived, same text.
    expect(
      formatOrderNumber({ display_id: 19, created_at: "2026-09-01", custom_display_id: "PG-2026-019" })
    ).toBe("PG-2026-019")
    expect(legacyOrderNumber({ id: "order_01abcdefgh", display_id: null })).toBe("PG-ABCDEFGH")
  })

  it("reads typed codes loosely, folding misread characters", () => {
    expect(parseOrderCode("pg-ord-7k2m9q")).toBe("PG-ORD-7K2M9Q")
    expect(parseOrderCode(" PG ORD 7K2M9Q ")).toBe("PG-ORD-7K2M9Q")
    expect(parseOrderCode("PGORD7K2M9Q")).toBe("PG-ORD-7K2M9Q")
    expect(parseOrderCode("7K2M9Q")).toBe("PG-ORD-7K2M9Q")
    expect(parseOrderCode("PG-ORD-7K2MOI")).toBe("PG-ORD-7K2M01")
    // A bare all-digit string is a Seq No., never a code.
    expect(parseOrderCode("123456")).toBeNull()
    expect(parseOrderCode("PG-ORD-123456")).toBe("PG-ORD-123456")
    expect(parseOrderCode("PG-2026-019")).toBeNull()
    expect(parseOrderCode("PG-ORD-7K2")).toBeNull()
  })

  it("reads legacy numbers, never a code", () => {
    expect(parseLegacyOrderNumber("PG-2026-019")).toBe(19)
    expect(parseLegacyOrderNumber("pg-19")).toBe(19)
    expect(parseLegacyOrderNumber("#12")).toBe(12)
    expect(parseLegacyOrderNumber("PG-ORD-7K2M95")).toBeNull()
    expect(parseLegacyOrderNumber("box")).toBeNull()
  })
})
