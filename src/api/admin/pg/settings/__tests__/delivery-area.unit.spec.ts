import {
  DEFAULT_DELIVERY_AREA,
  readDeliveryArea,
  validateDeliveryArea,
} from "../delivery-area"

describe("readDeliveryArea", () => {
  it("defaults to Greater Accra only when nothing is stored", () => {
    expect(DEFAULT_DELIVERY_AREA).toEqual({ accra_only: true })
    expect(readDeliveryArea(null)).toEqual({ accra_only: true })
    expect(readDeliveryArea({})).toEqual({ accra_only: true })
  })

  it("reads a saved switch either way", () => {
    expect(readDeliveryArea({ delivery_area: { accra_only: false } })).toEqual({ accra_only: false })
    expect(readDeliveryArea({ delivery_area: { accra_only: true } })).toEqual({ accra_only: true })
  })

  it("reads malformed values as ON, never as nationwide", () => {
    expect(readDeliveryArea({ delivery_area: "off" })).toEqual({ accra_only: true })
    expect(readDeliveryArea({ delivery_area: { accra_only: "false" } })).toEqual({ accra_only: true })
    expect(readDeliveryArea({ delivery_area: { accra_only: 0 } })).toEqual({ accra_only: true })
  })
})

describe("validateDeliveryArea", () => {
  it("accepts a boolean switch", () => {
    expect(validateDeliveryArea({ accra_only: true })).toEqual([])
    expect(validateDeliveryArea({ accra_only: false })).toEqual([])
  })

  it("refuses anything else", () => {
    expect(validateDeliveryArea(null)[0].field).toBe("config")
    expect(validateDeliveryArea({})[0].field).toBe("accra_only")
    expect(validateDeliveryArea({ accra_only: "yes" })[0].field).toBe("accra_only")
  })
})
