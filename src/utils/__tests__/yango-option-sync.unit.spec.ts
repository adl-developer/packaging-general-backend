import { DEFAULT_DELIVERY_QUOTE } from "../../api/admin/pg/settings/delivery-quote"
import { buildYangoOptionData } from "../yango-option-sync"

const LOCATION = {
  address: "14 Ring Road East",
  city: "Accra",
  phone: "+233200000000",
  lat: 5.5712,
  lng: -0.1812,
}
const NOW = new Date("2026-09-08T19:00:00Z")

describe("buildYangoOptionData", () => {
  it("keeps the option's existing data and sets the provider markers", () => {
    const data = buildYangoOptionData({ foo: "bar" }, DEFAULT_DELIVERY_QUOTE, LOCATION, NOW)
    expect(data).toMatchObject({ foo: "bar", id: "yango-scheduled", service_code: "scheduled" })
  })

  it("embeds the quote config plus the warehouse pin and address", () => {
    const data = buildYangoOptionData(null, { ...DEFAULT_DELIVERY_QUOTE, markup_percent: 12 }, LOCATION, NOW)
    expect(data.pg_quote).toEqual({
      ...DEFAULT_DELIVERY_QUOTE,
      markup_percent: 12,
      warehouse: { lat: 5.5712, lng: -0.1812, address: "14 Ring Road East", city: "Accra", phone: "+233200000000" },
      synced_at: "2026-09-08T19:00:00.000Z",
    })
  })

  it("writes a null warehouse when no Business Location is set (→ fallback fee at checkout)", () => {
    const data = buildYangoOptionData({}, DEFAULT_DELIVERY_QUOTE, null, NOW)
    expect((data.pg_quote as { warehouse: unknown }).warehouse).toBeNull()
  })

  it("replaces a previous pg_quote wholesale rather than merging stale keys", () => {
    const stale = { pg_quote: { enabled: false, warehouse: { lat: 1, lng: 1 }, junk: true } }
    const data = buildYangoOptionData(stale, DEFAULT_DELIVERY_QUOTE, LOCATION, NOW)
    const q = data.pg_quote as Record<string, unknown>
    expect(q.enabled).toBe(true)
    expect(q.junk).toBeUndefined()
  })
})
