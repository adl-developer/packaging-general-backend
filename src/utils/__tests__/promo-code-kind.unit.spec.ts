import { promoCodeKind } from "../promo-code-kind"

const active = (target_type: string | null) => ({
  code: "TEST10",
  status: "active",
  is_automatic: false,
  application_method: { target_type },
})

describe("promoCodeKind", () => {
  it("names a shipping-methods promotion a free-delivery code", () => {
    expect(promoCodeKind(active("shipping_methods"))).toBe("free_delivery")
  })

  it("names order and item promotions plain discounts", () => {
    expect(promoCodeKind(active("order"))).toBe("discount")
    expect(promoCodeKind(active("items"))).toBe("discount")
    expect(promoCodeKind(active(null))).toBe("discount")
  })

  it("is null for no promotion, an inactive one, or an automatic one", () => {
    expect(promoCodeKind(null)).toBeNull()
    expect(promoCodeKind(undefined)).toBeNull()
    expect(promoCodeKind({ ...active("shipping_methods"), status: "inactive" })).toBeNull()
    expect(promoCodeKind({ ...active("shipping_methods"), status: "draft" })).toBeNull()
    expect(promoCodeKind({ ...active("shipping_methods"), is_automatic: true })).toBeNull()
    expect(promoCodeKind({ ...active("shipping_methods"), code: null })).toBeNull()
  })
})
