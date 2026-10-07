import { DEFAULT_DELIVERY_QUOTE } from "../../../api/admin/pg/settings/delivery-quote"
import {
  applyMarkup,
  bucketGrams,
  planCheckoutQuote,
  quoteCacheKey,
  QUOTE_CACHE_PIN_DECIMALS,
  QUOTE_CACHE_WEIGHT_BUCKET_GRAMS,
  type QuoteContext,
} from "../quote-plan"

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
      // No cargo_type: Yango's pricing refuses every size value we can send
      // (409 suitable_offer_not_found, re-probed 2026-10-07) and prices the
      // smallest cargo body without one.
      expect(plan.payload.requirements).toEqual({ taxi_class: "cargo" })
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
    // boxes travel FLAT: 300 × 200 × 150 folds to 500 × 350, 8 mm thick
    expect(plan.payload.items).toEqual([
      { quantity: 10, weight: 0.4, size: { length: 0.5, width: 0.35, height: 0.008 } },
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

  it("keys the cache on class, pin (~110 m), 500 g weight bucket and pickup day — not line count", () => {
    const key = (items: QuoteContext["items"], address = PIN, now = NOW) => {
      const plan = planCheckoutQuote(OPTION_DATA, ctx(items, address), now)
      if (plan.kind !== "quote") throw new Error("expected a quote")
      return plan.cacheKey
    }
    const near = { metadata: { lat: PIN.metadata.lat + 0.00027, lng: PIN.metadata.lng } } // ~30 m north

    // 1.2 kg and 1.4 kg, pins 30 m apart, one line vs two lines → one entry
    expect(key([line(1, 1200)])).toBe(key([line(2, 700)], near))
    // the next 500 g bucket is a different entry
    expect(key([line(1, 1200)])).not.toBe(key([line(1, 1600)]))
    // a different class is a different entry (25 kg → Small van)
    expect(key([line(1, 1200)])).not.toBe(key([line(50, 500)]))
    // the pickup day is part of the key: quoting after midnight prices the NEXT morning
    expect(key([line(1, 1200)])).not.toBe(key([line(1, 1200)], PIN, new Date("2026-09-09T00:02:00Z")))
    // a pin ~1 km away is a different entry
    const far = { metadata: { lat: PIN.metadata.lat + 0.009, lng: PIN.metadata.lng } }
    expect(key([line(1, 1200)])).not.toBe(key([line(1, 1200)], far))

    expect(key([line(1, 1200)])).toBe("courier|-0.187,5.604|w:1500|d:2026-09-09")
    expect(key([line(50, 500)])).toBe("cargo:van|-0.187,5.604|w:25000|d:2026-09-09")
  })
})

describe("planCheckoutQuote — flat-packed volume (2026-10-07)", () => {
  const box = (quantity: number, length: number, width: number, height: number, grams = 12) =>
    line(quantity, grams, null, { variant: { weight: grams, length, width, height } })
  const cls = (items: QuoteContext["items"]) => {
    const plan = planCheckoutQuote(OPTION_DATA, ctx(items), NOW)
    if (plan.kind !== "quote") throw new Error(`expected a quote, got ${plan.reason}`)
    return plan
  }

  it("200 Mega Boxes (2.4 kg) go by cargo, priced without a cargo_type (PG-ORD-K5XN3V)", () => {
    const plan = cls([box(200, 600, 600, 600)])
    expect(plan.deliveryClass).toEqual({ taxi_class: "cargo", cargo_type: "van" })
    expect(plan.payload.requirements).toEqual({ taxi_class: "cargo" })
  })

  it("up to five boxes longer than 80 cm flat may still go by courier", () => {
    expect(cls([box(5, 600, 600, 600)]).deliveryClass).toEqual({ taxi_class: "courier" })
    expect(cls([box(6, 600, 600, 600)]).deliveryClass).toEqual({ taxi_class: "cargo", cargo_type: "van" })
  })

  it("the five-unit allowance counts every oversize product together", () => {
    // 3 Mega (1200 mm) + 3 of a 450 × 450 × 100 box (900 mm) = 6 oversize units
    expect(cls([box(3, 600, 600, 600), box(3, 450, 450, 100)]).deliveryClass).toEqual({
      taxi_class: "cargo",
      cargo_type: "van",
    })
    // exactly 80 cm is NOT oversize: 10 Cubes (400³ → 800 × 800) stay courier
    expect(cls([box(10, 400, 400, 400)]).deliveryClass).toEqual({ taxi_class: "courier" })
  })

  it("past 200 litres of flat boxes moves to cargo (Everyday Box: 67 fit, 68 do not)", () => {
    expect(cls([box(67, 378, 287, 272)]).deliveryClass).toEqual({ taxi_class: "courier" })
    expect(cls([box(68, 378, 287, 272)]).deliveryClass).toEqual({ taxi_class: "cargo", cargo_type: "van" })
  })

  it("a line without dimensions adds no volume (weight still counts)", () => {
    expect(cls([line(500, 12)]).deliveryClass).toEqual({ taxi_class: "courier" })
  })

  it("a volume-cargo order keys the cache as cargo, so it never reuses a courier quote", () => {
    expect(cls([box(6, 600, 600, 600)]).cacheKey).toBe("cargo:van|-0.187,5.604|w:500|d:2026-09-09")
  })
})

describe("quote cache key helpers", () => {
  it("bucketGrams rounds UP to the next 500 g", () => {
    expect(QUOTE_CACHE_WEIGHT_BUCKET_GRAMS).toBe(500)
    expect(bucketGrams(1)).toBe(500)
    expect(bucketGrams(499)).toBe(500)
    expect(bucketGrams(500)).toBe(500)
    expect(bucketGrams(1200)).toBe(1500)
    expect(bucketGrams(1400)).toBe(1500)
    expect(bucketGrams(1500)).toBe(1500)
    expect(bucketGrams(1600)).toBe(2000)
    expect(bucketGrams(0)).toBe(0)
  })

  it("quoteCacheKey rounds the pin to 3 decimals and keys on the due DAY", () => {
    expect(QUOTE_CACHE_PIN_DECIMALS).toBe(3)
    const key = quoteCacheKey({
      deliveryClass: { taxi_class: "courier" },
      pin: [-0.18701, 5.60371],
      totalGrams: 1200,
      due: "2026-09-09T09:00:00Z",
    })
    expect(key).toBe("courier|-0.187,5.604|w:1500|d:2026-09-09")
    expect(
      quoteCacheKey({
        deliveryClass: { taxi_class: "cargo", cargo_type: "lcv_m" },
        pin: [-0.0004, 5.6],
        totalGrams: 400_000,
        due: "2026-09-14T09:00:00Z",
      })
    ).toBe("cargo:lcv_m|0.000,5.600|w:400000|d:2026-09-14") // no "-0.000"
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
