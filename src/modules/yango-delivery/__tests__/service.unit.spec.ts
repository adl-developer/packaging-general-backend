import { DEFAULT_DELIVERY_QUOTE } from "../../../api/admin/pg/settings/delivery-quote"
import YangoFulfillmentProviderService, {
  CHECKOUT_QUOTE_TIMEOUT_MS,
  QUOTE_CACHE_MAX_ENTRIES,
  QUOTE_CACHE_TTL_MS,
} from "../service"

const OPTION_DATA = {
  id: "yango-scheduled",
  service_code: "scheduled",
  pg_quote: {
    ...DEFAULT_DELIVERY_QUOTE,
    warehouse: { lat: 5.5712, lng: -0.1812, address: "14 Ring Road East", city: "Accra" },
  },
}
const PIN = { lat: 5.60371, lng: -0.18701 }
const CONTEXT = {
  items: [{ quantity: 10, variant: { weight: 400 }, product: { weight: 400 } }],
  shipping_address: { metadata: PIN },
} as never

/** A one-line cart of `grams` per unit shipped to `pin`. */
const cart = (pin: { lat: number; lng: number }, grams: number, quantity = 1) =>
  ({
    items: [{ quantity, variant: { weight: grams }, product: { weight: grams } }],
    shipping_address: { metadata: pin },
  }) as never

function makeService(options: Record<string, unknown>, checkPrice?: jest.Mock) {
  const svc = new YangoFulfillmentProviderService({ logger: undefined }, options as never)
  if (checkPrice) {
    ;(svc as unknown as { client_: unknown }).client_ = { checkPrice }
  }
  return svc
}

function cacheSize(svc: YangoFulfillmentProviderService): number {
  return (svc as unknown as { quoteCache_: Map<string, unknown> }).quoteCache_.size
}

/** A `fetch` that never answers but honours the abort signal, like a stalled upstream. */
function stalledFetch() {
  return jest.fn(
    (_url: string, init: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          const err = new Error("This operation was aborted")
          err.name = "AbortError"
          reject(err)
        })
      })
  )
}

describe("YangoFulfillmentProviderService.calculatePrice", () => {
  it("prices a quotable cart at the Yango quote plus the markup", async () => {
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

  it("asks Yango for the checkout quote with the 5 s / no-retry option", async () => {
    const checkPrice = jest.fn().mockResolvedValue({ price: "10.00" })
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    await svc.calculatePrice(OPTION_DATA, {}, CONTEXT)
    expect(CHECKOUT_QUOTE_TIMEOUT_MS).toBe(5_000)
    expect(checkPrice).toHaveBeenCalledWith(expect.objectContaining({ route_points: expect.any(Array) }), {
      timeoutMs: CHECKOUT_QUOTE_TIMEOUT_MS,
      retry: false,
    })
  })
})

describe("YangoFulfillmentProviderService.validateFulfillmentData — checkout class (2026-10-07)", () => {
  it("records the class the attached price came from", async () => {
    const checkPrice = jest.fn().mockResolvedValue({ price: "40.80" })
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    await svc.calculatePrice(OPTION_DATA, {}, CONTEXT) // Medusa prices before it validates
    const data = await svc.validateFulfillmentData(OPTION_DATA, {}, CONTEXT)
    expect(data).toEqual({
      pg_checkout_class: { delivery_class: "courier", vehicle_type: null, basis: "quote" },
    })
  })

  it("records a fallback when the live quote failed (the flat fee was charged)", async () => {
    const checkPrice = jest.fn().mockRejectedValue(new Error("boom"))
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    await svc.calculatePrice(OPTION_DATA, {}, CONTEXT)
    const data = await svc.validateFulfillmentData(OPTION_DATA, {}, CONTEXT)
    expect(data).toEqual({
      pg_checkout_class: { delivery_class: null, vehicle_type: null, basis: "fallback" },
    })
  })

  it("overwrites a client-supplied record, keeping other method data", async () => {
    const svc = makeService({ oauthToken: "t" }, jest.fn().mockResolvedValue({ price: "40.80" }))
    await svc.calculatePrice(OPTION_DATA, {}, CONTEXT)
    const spoofed = { note: "x", pg_checkout_class: { delivery_class: "cargo", vehicle_type: "van_xs", basis: "quote" } }
    expect(await svc.validateFulfillmentData(OPTION_DATA, spoofed, CONTEXT)).toEqual({
      note: "x",
      pg_checkout_class: { delivery_class: "courier", vehicle_type: null, basis: "quote" },
    })
  })

  it("never throws: a broken context drops the record", async () => {
    const svc = makeService({ oauthToken: "t" })
    const spoofed = { pg_checkout_class: { delivery_class: "cargo", vehicle_type: "van_xs", basis: "quote" } }
    await expect(
      svc.validateFulfillmentData(OPTION_DATA, spoofed, {
        shipping_address: { metadata: PIN },
        get items() {
          throw new Error("x")
        },
      } as never)
    ).resolves.toEqual({})
  })
})

describe("YangoFulfillmentProviderService — quote cache", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date("2026-09-08T10:00:00Z") })
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it("pins 30 m apart at 1.2 kg and 1.4 kg share one entry (one HTTP call)", async () => {
    const checkPrice = jest.fn().mockResolvedValue({ price: "10.00" })
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    const near = { lat: PIN.lat + 0.00027, lng: PIN.lng } // ~30 m north
    await svc.calculatePrice(OPTION_DATA, {}, cart(PIN, 1200))
    await svc.calculatePrice(OPTION_DATA, {}, cart(near, 700, 2)) // 1.4 kg as two units
    expect(checkPrice).toHaveBeenCalledTimes(1)
    expect(cacheSize(svc)).toBe(1)
  })

  it("1.6 kg is the next 500 g bucket → its own entry", async () => {
    const checkPrice = jest.fn().mockResolvedValue({ price: "10.00" })
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    await svc.calculatePrice(OPTION_DATA, {}, cart(PIN, 1200))
    await svc.calculatePrice(OPTION_DATA, {}, cart(PIN, 1600))
    expect(checkPrice).toHaveBeenCalledTimes(2)
    expect(cacheSize(svc)).toBe(2)
  })

  it("keeps an entry for 10 minutes, then re-fetches", async () => {
    expect(QUOTE_CACHE_TTL_MS).toBe(10 * 60_000)
    const checkPrice = jest.fn().mockResolvedValue({ price: "10.00" })
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    await svc.calculatePrice(OPTION_DATA, {}, cart(PIN, 1200))
    jest.advanceTimersByTime(9 * 60_000)
    await svc.calculatePrice(OPTION_DATA, {}, cart(PIN, 1200))
    expect(checkPrice).toHaveBeenCalledTimes(1)
    jest.advanceTimersByTime(60_000 + 1)
    await svc.calculatePrice(OPTION_DATA, {}, cart(PIN, 1200))
    expect(checkPrice).toHaveBeenCalledTimes(2)
  })

  it("a different pickup day is a different entry, even inside the TTL", async () => {
    const checkPrice = jest.fn().mockResolvedValue({ price: "10.00" })
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    jest.setSystemTime(new Date("2026-09-08T23:58:00Z")) // pickup 09-09
    await svc.calculatePrice(OPTION_DATA, {}, cart(PIN, 1200))
    jest.setSystemTime(new Date("2026-09-08T23:59:00Z"))
    await svc.calculatePrice(OPTION_DATA, {}, cart(PIN, 1200))
    expect(checkPrice).toHaveBeenCalledTimes(1)
    jest.setSystemTime(new Date("2026-09-09T00:02:00Z")) // pickup 09-10, four minutes later
    await svc.calculatePrice(OPTION_DATA, {}, cart(PIN, 1200))
    expect(checkPrice).toHaveBeenCalledTimes(2)
  })

  it("a stalled Yango returns the fallback fee after 5 s, with no retry and without throwing", async () => {
    const realFetch = global.fetch
    const fetchMock = stalledFetch()
    global.fetch = fetchMock as unknown as typeof fetch
    try {
      const svc = makeService({ oauthToken: "t" }) // the real client
      let settled = false
      const pending = svc.calculatePrice(OPTION_DATA, {}, CONTEXT)
      void pending.then(() => (settled = true))
      await jest.advanceTimersByTimeAsync(CHECKOUT_QUOTE_TIMEOUT_MS - 1)
      expect(settled).toBe(false)
      await jest.advanceTimersByTimeAsync(1)
      await expect(pending).resolves.toEqual({ calculated_amount: 30, is_calculated_price_tax_inclusive: false })
      // past the retry back-off window: still a single request
      await jest.advanceTimersByTimeAsync(2_000)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      global.fetch = realFetch
    }
  })

  it("the sweep keeps the cache bounded under a burst of distinct carts", async () => {
    const checkPrice = jest.fn().mockResolvedValue({ price: "10.00" })
    const svc = makeService({ oauthToken: "t" }, checkPrice)
    const n = QUOTE_CACHE_MAX_ENTRIES + 100
    for (let i = 0; i < n; i++) {
      // every pin its own 3-decimal cell
      await svc.calculatePrice(OPTION_DATA, {}, cart({ lat: 5 + i * 0.001, lng: -0.187 }, 1000))
    }
    expect(checkPrice).toHaveBeenCalledTimes(n)
    expect(cacheSize(svc)).toBeLessThanOrEqual(QUOTE_CACHE_MAX_ENTRIES)
    expect(cacheSize(svc)).toBeGreaterThan(0)
  })
})
