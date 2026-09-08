import { DEFAULT_DELIVERY_QUOTE } from "../../../api/admin/pg/settings/delivery-quote"
import YangoFulfillmentProviderService from "../service"

const OPTION_DATA = {
  id: "yango-scheduled",
  service_code: "scheduled",
  pg_quote: {
    ...DEFAULT_DELIVERY_QUOTE,
    warehouse: { lat: 5.5712, lng: -0.1812, address: "14 Ring Road East", city: "Accra" },
  },
}
const CONTEXT = {
  items: [{ quantity: 10, variant: { weight: 400 }, product: { weight: 400 } }],
  shipping_address: { metadata: { lat: 5.60371, lng: -0.18701 } },
} as never

function makeService(options: Record<string, unknown>, checkPrice?: jest.Mock) {
  const svc = new YangoFulfillmentProviderService({ logger: undefined }, options as never)
  if (checkPrice) {
    ;(svc as unknown as { client_: unknown }).client_ = { checkPrice }
  }
  return svc
}

describe("YangoFulfillmentProviderService.calculatePrice", () => {
  it("prices a quotable cart at Yango's quote plus the markup", async () => {
    const checkPrice = jest.fn().mockResolvedValue({ price: "40.80", currency_rules: { code: "GHS" } })
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    const res = await svc.calculatePrice(OPTION_DATA, {}, CONTEXT)
    expect(res).toEqual({ calculated_amount: 46.92, is_calculated_price_tax_inclusive: false })
    expect(checkPrice).toHaveBeenCalledTimes(1)
    expect(checkPrice.mock.calls[0][0].requirements).toEqual({ taxi_class: "courier" })
  })

  it("returns the fallback fee, never throws, when Yango fails", async () => {
    const checkPrice = jest.fn().mockRejectedValue(new Error("boom"))
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    await expect(svc.calculatePrice(OPTION_DATA, {}, CONTEXT)).resolves.toEqual({
      calculated_amount: 30,
      is_calculated_price_tax_inclusive: false,
    })
  })

  it("returns the fallback fee on a non-numeric price", async () => {
    const checkPrice = jest.fn().mockResolvedValue({ price: "n/a" })
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    expect((await svc.calculatePrice(OPTION_DATA, {}, CONTEXT)).calculated_amount).toBe(30)
  })

  it("falls back without calling Yango when the option carries no config", async () => {
    const checkPrice = jest.fn()
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    expect((await svc.calculatePrice({}, {}, CONTEXT)).calculated_amount).toBe(30)
    expect(checkPrice).not.toHaveBeenCalled()
  })

  it("falls back at the configured fee when no token is configured", async () => {
    const svc = makeService({})
    expect(svc.isEnabled()).toBe(false)
    const data = { pg_quote: { ...OPTION_DATA.pg_quote, fallback_fee: 25 } }
    expect((await svc.calculatePrice(data, {}, CONTEXT)).calculated_amount).toBe(25)
  })

  it("serves a repeat quote from the cache", async () => {
    const checkPrice = jest.fn().mockResolvedValue({ price: "10.00" })
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    await svc.calculatePrice(OPTION_DATA, {}, CONTEXT)
    await svc.calculatePrice(OPTION_DATA, {}, CONTEXT)
    expect(checkPrice).toHaveBeenCalledTimes(1)
  })
})
