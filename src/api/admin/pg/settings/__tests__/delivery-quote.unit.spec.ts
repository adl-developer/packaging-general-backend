import {
  DEFAULT_DELIVERY_QUOTE,
  readDeliveryQuote,
  validateDeliveryQuote,
} from "../delivery-quote"

describe("readDeliveryQuote", () => {
  it("returns defaults when nothing is stored", () => {
    expect(readDeliveryQuote(null)).toEqual(DEFAULT_DELIVERY_QUOTE)
    expect(readDeliveryQuote(undefined)).toEqual(DEFAULT_DELIVERY_QUOTE)
    expect(readDeliveryQuote({})).toEqual(DEFAULT_DELIVERY_QUOTE)
  })

  it("has the agreed defaults: on, 15%, GH₵30, 20/300/700 kg", () => {
    expect(DEFAULT_DELIVERY_QUOTE).toEqual({
      enabled: true,
      markup_percent: 15,
      fallback_fee: 30,
      courier_max_kg: 20,
      cargo_s_max_kg: 300,
      cargo_m_max_kg: 700,
    })
  })

  it("reads a stored config", () => {
    const stored = {
      enabled: false,
      markup_percent: 10,
      fallback_fee: 25,
      courier_max_kg: 15,
      cargo_s_max_kg: 250,
      cargo_m_max_kg: 600,
    }
    expect(readDeliveryQuote({ delivery_quote: stored })).toEqual(stored)
  })

  it("falls back PER FIELD on malformed values", () => {
    const cfg = readDeliveryQuote({
      delivery_quote: { markup_percent: "lots", fallback_fee: -1, enabled: "yes", courier_max_kg: 12 },
    })
    expect(cfg.markup_percent).toBe(15)
    expect(cfg.fallback_fee).toBe(30)
    expect(cfg.enabled).toBe(true)
    expect(cfg.courier_max_kg).toBe(12)
  })

  it("falls back to the default ladder when the stored one does not ascend", () => {
    const cfg = readDeliveryQuote({
      delivery_quote: { courier_max_kg: 400, cargo_s_max_kg: 300, cargo_m_max_kg: 700 },
    })
    expect([cfg.courier_max_kg, cfg.cargo_s_max_kg, cfg.cargo_m_max_kg]).toEqual([20, 300, 700])
  })
})

describe("validateDeliveryQuote", () => {
  const ok = { ...DEFAULT_DELIVERY_QUOTE }
  const fields = (input: unknown) => validateDeliveryQuote(input).map((e) => e.field)

  it("accepts the defaults", () => {
    expect(validateDeliveryQuote(ok)).toEqual([])
  })

  it("rejects a markup outside 0..200", () => {
    expect(fields({ ...ok, markup_percent: 250 })).toContain("markup_percent")
    expect(fields({ ...ok, markup_percent: -1 })).toContain("markup_percent")
    expect(fields({ ...ok, markup_percent: "15" })).toContain("markup_percent")
  })

  it("rejects a negative or absurd fallback fee", () => {
    expect(fields({ ...ok, fallback_fee: -5 })).toContain("fallback_fee")
    expect(fields({ ...ok, fallback_fee: 10001 })).toContain("fallback_fee")
  })

  it("requires the ladder to ascend and start above zero", () => {
    expect(fields({ ...ok, cargo_s_max_kg: 20 })).toContain("cargo_s_max_kg")
    expect(fields({ ...ok, cargo_m_max_kg: 300 })).toContain("cargo_m_max_kg")
    expect(fields({ ...ok, courier_max_kg: 0 })).toContain("courier_max_kg")
  })

  it("requires enabled to be a boolean", () => {
    expect(fields({ ...ok, enabled: "true" })).toContain("enabled")
  })

  it("rejects a non-object", () => {
    expect(validateDeliveryQuote(null).length).toBeGreaterThan(0)
    expect(validateDeliveryQuote("x").length).toBeGreaterThan(0)
  })
})
