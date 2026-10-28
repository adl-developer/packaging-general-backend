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

describe("flatFallbackFor — a zero the admin configured (2026-10-28)", () => {
  // Prod 2026-10-28: live quotes off + fallback fee 0 → the provider priced
  // GHS 0 and the guard swapped in Standard Delivery at GH₵30.
  const pgQuote = (fallback_fee: unknown, enabled = false) => ({
    ...yango,
    data: { id: "yango-scheduled", pg_quote: { enabled, fallback_fee, markup_percent: 15 } },
  })

  it("keeps the zero-priced Yango method when the fallback fee is set to 0", () => {
    expect(flatFallbackFor(pgQuote(0), 0, [flat, pgQuote(0)])).toBeNull()
    expect(flatFallbackFor(pgQuote(0), "0", [flat, pgQuote(0)])).toBeNull()
  })

  it("keeps it with live quotes on too (Yango could not price → the 0 fee)", () => {
    expect(flatFallbackFor(pgQuote(0, true), 0, [flat])).toBeNull()
  })

  it("still falls back when the method has no amount at all", () => {
    expect(flatFallbackFor(pgQuote(0), null, [flat])?.id).toBe("so_flat")
    expect(flatFallbackFor(pgQuote(0), undefined, [flat])?.id).toBe("so_flat")
  })

  it("still falls back when the configured fee is not 0", () => {
    expect(flatFallbackFor(pgQuote(30), 0, [flat])?.id).toBe("so_flat")
  })

  it("still falls back when the option carries no synced config", () => {
    expect(flatFallbackFor({ ...yango, data: null }, 0, [flat])?.id).toBe("so_flat")
    expect(flatFallbackFor({ ...yango, data: { id: "yango-scheduled" } }, 0, [flat])?.id).toBe("so_flat")
  })

  it("treats a malformed fee as not configured (the provider used its GH₵30 default)", () => {
    expect(flatFallbackFor(pgQuote("0"), 0, [flat])?.id).toBe("so_flat")
    expect(flatFallbackFor(pgQuote(null), 0, [flat])?.id).toBe("so_flat")
  })
})
