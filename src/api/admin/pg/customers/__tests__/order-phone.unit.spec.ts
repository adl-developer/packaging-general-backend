import { orderPhoneOf } from "../codes"

describe("orderPhoneOf", () => {
  it("prefers the checkout contact phone", () => {
    expect(
      orderPhoneOf({
        metadata: { contact_phone: " 0241234567 " },
        shipping_address: { phone: "0209999999" },
      })
    ).toBe("0241234567")
  })

  it("falls back to the delivery address phone", () => {
    expect(
      orderPhoneOf({
        metadata: { contact_phone: "  " },
        shipping_address: { phone: "0209999999" },
      })
    ).toBe("0209999999")
  })

  it("returns null when the order carries no phone", () => {
    expect(orderPhoneOf({ metadata: null, shipping_address: null })).toBeNull()
    expect(orderPhoneOf({})).toBeNull()
  })
})
