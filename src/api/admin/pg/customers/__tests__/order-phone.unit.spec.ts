import { checkoutContactOf, checkoutNameOf, orderPhoneOf } from "../codes"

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

describe("checkoutNameOf", () => {
  it("uses the delivery page's name", () => {
    expect(
      checkoutNameOf({
        metadata: { contact_person: "Someone Else" },
        shipping_address: { first_name: "Ama", last_name: "Mensah Boateng" },
      })
    ).toBe("Ama Mensah Boateng")
  })

  it("reads a single-word name stored as first AND last once", () => {
    expect(
      checkoutNameOf({ shipping_address: { first_name: "Tina", last_name: "tina" } })
    ).toBe("Tina")
  })

  it("skips the form's 'Customer' placeholder for the contact person", () => {
    expect(
      checkoutNameOf({
        metadata: { contact_person: "Kofi Asante" },
        shipping_address: { first_name: "Customer", last_name: "Customer" },
      })
    ).toBe("Kofi Asante")
  })

  it("returns null with no name anywhere", () => {
    expect(checkoutNameOf({ metadata: {}, shipping_address: null })).toBeNull()
  })
})

describe("checkoutContactOf", () => {
  it("takes the first name and first phone across sources, independently", () => {
    expect(
      checkoutContactOf([
        { shipping_address: { phone: "0241111111" } },
        { shipping_address: { first_name: "Efua", last_name: "Owusu", phone: "0242222222" } },
      ])
    ).toEqual({ name: "Efua Owusu", phone: "0241111111" })
  })
})
