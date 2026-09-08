import { DEFAULT_DELIVERY_QUOTE } from "../../../api/admin/pg/settings/delivery-quote"
import { applyMarkup, planCheckoutQuote, type QuoteContext } from "../quote-plan"

const WAREHOUSE = { lat: 5.5712, lng: -0.1812, address: "14 Ring Road East", city: "Accra" }
const OPTION_DATA = {
  id: "yango-scheduled",
  service_code: "scheduled",
  pg_quote: { ...DEFAULT_DELIVERY_QUOTE, warehouse: WAREHOUSE },
}
const PIN = { metadata: { lat: 5.60371, lng: -0.18701 } }
const NOW = new Date("2026-09-08T18:30:00Z")

const line = (
  quantity: number,
  variantWeight: number | null,
  productWeight: number | null = null,
  extra: Record<string, unknown> = {}
) => ({
  quantity,
  variant: { weight: variantWeight },
  product: { weight: productWeight },
  ...extra,
})

const ctx = (items: QuoteContext["items"], shipping_address: QuoteContext["shipping_address"] = PIN): QuoteContext => ({
  items,
  shipping_address,
})

describe("planCheckoutQuote — fallbacks", () => {
  it("no pg_quote on the option → fallback at the default fee", () => {
    const plan = planCheckoutQuote({}, ctx([line(1, 400)]), NOW)
    expect(plan).toEqual({ kind: "fallback", reason: "no_config", fee: 30 })
    expect(planCheckoutQuote(null, ctx([line(1, 400)]), NOW).kind).toBe("fallback")
  })

  it("quotes switched off → fallback at the CONFIGURED fee", () => {
    const data = { pg_quote: { ...OPTION_DATA.pg_quote, enabled: false, fallback_fee: 42 } }
    expect(planCheckoutQuote(data, ctx([line(1, 400)]), NOW)).toEqual({
      kind: "fallback",
      reason: "disabled",
      fee: 42,
    })
  })

  it("no warehouse → no_warehouse", () => {
    const data = { pg_quote: { ...OPTION_DATA.pg_quote, warehouse: null } }
    expect(planCheckoutQuote(data, ctx([line(1, 400)]), NOW)).toMatchObject({ reason: "no_warehouse" })
  })

  it("no map pin → no_pin", () => {
    expect(planCheckoutQuote(OPTION_DATA, ctx([line(1, 400)], { metadata: {} }), NOW)).toMatchObject({
      reason: "no_pin",
    })
    expect(planCheckoutQuote(OPTION_DATA, ctx([line(1, 400)], null), NOW)).toMatchObject({ reason: "no_pin" })
  })

  it("nothing to ship → no_items", () => {
    expect(planCheckoutQuote(OPTION_DATA, ctx([]), NOW)).toMatchObject({ reason: "no_items" })
    // a cart holding only the platform-fee line has nothing to ship either
    const feeOnly = [line(1, null, null, { metadata: { pg_platform_fee: true } })]
    expect(planCheckoutQuote(OPTION_DATA, ctx(feeOnly), NOW)).toMatchObject({ reason: "no_items" })
  })

  it("a line with neither variant nor product weight → unweighed_line", () => {
    expect(planCheckoutQuote(OPTION_DATA, ctx([line(1, 400), line(2, null)]), NOW)).toMatchObject({
      reason: "unweighed_line",
    })
  })

  it("heavier than the ladder → over_ladder", () => {
    expect(planCheckoutQuote(OPTION_DATA, ctx([line(800, 1000)]), NOW)).toMatchObject({
      reason: "over_ladder",
    })
  })
})

describe("planCheckoutQuote — the quote", () => {
  it("sums variant weight × quantity, falling back to the product weight", () => {
    // 10 × 400 g + 5 × 900 g (product fallback) = 8.5 kg → courier
    const plan = planCheckoutQuote(OPTION_DATA, ctx([line(10, 400), line(5, null, 900)]), NOW)
    expect(plan.kind).toBe("quote")
    if (plan.kind !== "quote") return
    expect(plan.totalGrams).toBe(8_500)
    expect(plan.deliveryClass).toEqual({ taxi_class: "courier" })
    expect(plan.payload.requirements).toEqual({ taxi_class: "courier" })
  })

  it("skips the platform-fee line when weighing", () => {
    const items = [line(10, 400), line(1, null, null, { metadata: { pg_platform_fee: true } })]
    const plan = planCheckoutQuote(OPTION_DATA, ctx(items), NOW)
    expect(plan).toMatchObject({ kind: "quote", totalGrams: 4_000 })
  })

  it("25 kg books a Small van", () => {
    const plan = planCheckoutQuote(OPTION_DATA, ctx([line(50, 500)]), NOW)
    expect(plan).toMatchObject({
      kind: "quote",
      deliveryClass: { taxi_class: "cargo", cargo_type: "van" },
    })
    if (plan.kind === "quote") {
      expect(plan.payload.requirements).toEqual({ taxi_class: "cargo", cargo_type: "van" })
    }
  })

  it("builds the flat check-price payload: warehouse → pin, kg weights, metres, next morning", () => {
    const items = [
      line(10, 400, null, { variant: { weight: 400, length: 300, width: 200, height: 150 } }),
      line(2, 250),
    ]
    const plan = planCheckoutQuote(OPTION_DATA, ctx(items), NOW)
    expect(plan.kind).toBe("quote")
    if (plan.kind !== "quote") return
    expect(plan.payload.route_points).toEqual([
      { id: 1, coordinates: [-0.1812, 5.5712], fullname: "14 Ring Road East, Accra" },
      { id: 2, coordinates: [-0.18701, 5.60371], fullname: "Delivery address" },
    ])
    expect(plan.payload.items).toEqual([
      { quantity: 10, weight: 0.4, size: { length: 0.3, width: 0.2, height: 0.15 } },
      { quantity: 2, weight: 0.25 },
    ])
    expect(plan.payload.due).toBe("2026-09-09T09:00:00Z")
    expect(plan.markupPercent).toBe(15)
    expect(plan.fee).toBe(30)
  })

  it("reads the pin from any of the stored coordinate spellings", () => {
    const alt = { metadata: { latitude: 5.6, longitude: -0.19 } }
    const plan = planCheckoutQuote(OPTION_DATA, ctx([line(1, 400)], alt), NOW)
    expect(plan.kind).toBe("quote")
    if (plan.kind === "quote") expect(plan.payload.route_points[1].coordinates).toEqual([-0.19, 5.6])
  })

  it("keys the cache on class, destination, weight and line count", () => {
    const a = planCheckoutQuote(OPTION_DATA, ctx([line(1, 400)]), NOW)
    const b = planCheckoutQuote(OPTION_DATA, ctx([line(2, 200)]), NOW)
    const c = planCheckoutQuote(OPTION_DATA, ctx([line(1, 400), line(1, 1)]), NOW)
    if (a.kind !== "quote" || b.kind !== "quote" || c.kind !== "quote") throw new Error("expected quotes")
    expect(a.cacheKey).toBe(b.cacheKey) // same class, pin, total weight, one line each
    expect(a.cacheKey).not.toBe(c.cacheKey)
    expect(a.cacheKey).toContain("courier")
  })

  it("uses the option's own ladder, not the defaults", () => {
    const data = { pg_quote: { ...OPTION_DATA.pg_quote, courier_max_kg: 2 } }
    const plan = planCheckoutQuote(data, ctx([line(10, 400)]), NOW) // 4 kg
    expect(plan).toMatchObject({ kind: "quote", deliveryClass: { taxi_class: "cargo", cargo_type: "van" } })
  })
})

describe("applyMarkup", () => {
  it("adds the percentage and rounds to pesewas", () => {
    expect(applyMarkup(40.8, 15)).toBe(46.92)
    expect(applyMarkup(13.2, 0)).toBe(13.2)
    expect(applyMarkup(10, 12.5)).toBe(11.25)
  })
})
