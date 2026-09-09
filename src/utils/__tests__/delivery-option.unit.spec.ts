import {
  chooseDeliveryOption,
  flatFallbackFor,
} from "../delivery-option"

const flat = { id: "so_flat", name: "Standard Delivery", price_type: "flat" }
const yango = { id: "so_yango", name: "Yango Delivery", price_type: "calculated" }

describe("chooseDeliveryOption", () => {
  it("prefers the calculated (Yango) option whatever the listing order", () => {
    expect(chooseDeliveryOption([flat, yango])?.id).toBe("so_yango")
    expect(chooseDeliveryOption([yango, flat])?.id).toBe("so_yango")
  })

  it("takes the flat option when no calculated option is listed", () => {
    expect(chooseDeliveryOption([flat])?.id).toBe("so_flat")
  })

  it("returns null when the cart has no options at all", () => {
    expect(chooseDeliveryOption([])).toBeNull()
    expect(chooseDeliveryOption(undefined)).toBeNull()
  })
})

describe("flatFallbackFor", () => {
  it("names the flat option when a calculated method was attached at zero", () => {
    expect(flatFallbackFor(yango, 0, [flat, yango])?.id).toBe("so_flat")
    expect(flatFallbackFor(yango, null, [flat, yango])?.id).toBe("so_flat")
  })

  it("is null when the calculated method carries a real price", () => {
    expect(flatFallbackFor(yango, 43.2, [flat, yango])).toBeNull()
  })

  it("is null when the attached method is already the flat one", () => {
    expect(flatFallbackFor(flat, 30, [flat, yango])).toBeNull()
    expect(flatFallbackFor(flat, 0, [flat, yango])).toBeNull()
  })

  it("is null when there is no flat option to fall back to", () => {
    expect(flatFallbackFor(yango, 0, [yango])).toBeNull()
  })
})
