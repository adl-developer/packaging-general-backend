import { buildInventoryPayload, readThreshold } from "../aggregate"

const LOC = "sloc_1"

function product(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "prod_1",
    title: "Standard Shipping Carton",
    categories: [{ name: "RSC Cartons" }],
    variants: [
      {
        id: "var_1",
        title: "Small",
        sku: "RSC-S",
        inventory: [
          {
            id: "iitem_1",
            metadata: { low_stock_threshold: 100 } as Record<string, unknown>,
            location_levels: [
              { location_id: LOC, stocked_quantity: 500, reserved_quantity: 0 },
            ],
            reservation_items: [
              { id: "res_1", quantity: 120, line_item_id: "li_1", description: null, created_at: "2026-07-01T00:00:00.000Z" },
              { id: "res_2", quantity: 30, line_item_id: null, description: "Held for Kofi", created_at: "2026-07-02T00:00:00.000Z" },
            ],
          },
        ],
      },
    ],
    ...overrides,
  }
}

describe("buildInventoryPayload", () => {
  it("partitions reservations into orders_used and staff reserved", () => {
    const out = buildInventoryPayload({
      locationId: LOC,
      products: [product()],
      orderedInRange: new Map(),
    })
    const v = out.products[0].variants[0]
    expect(v.total_stock).toBe(500)
    expect(v.orders_used).toBe(120)
    expect(v.reserved).toBe(30)
    expect(v.available).toBe(350)
  })

  it("exposes only staff holds in staff_reservations, with the reason", () => {
    const out = buildInventoryPayload({
      locationId: LOC,
      products: [product()],
      orderedInRange: new Map(),
    })
    expect(out.products[0].variants[0].staff_reservations).toEqual([
      { id: "res_2", quantity: 30, reason: "Held for Kofi", created_at: "2026-07-02T00:00:00.000Z" },
    ])
  })

  it("flags a variant in alert when available is at or below its threshold", () => {
    const p = product()
    p.variants[0].inventory[0].location_levels[0].stocked_quantity = 200
    // available = 200 - 120 - 30 = 50, threshold 100
    const out = buildInventoryPayload({ locationId: LOC, products: [p], orderedInRange: new Map() })
    expect(out.products[0].variants[0].in_alert).toBe(true)
    expect(out.products[0].in_alert).toBe(true)
  })

  it("never alerts a variant with no threshold set", () => {
    const p = product()
    p.variants[0].inventory[0].metadata = {}
    p.variants[0].inventory[0].location_levels[0].stocked_quantity = 0
    const out = buildInventoryPayload({ locationId: LOC, products: [p], orderedInRange: new Map() })
    expect(out.products[0].variants[0].threshold).toBeNull()
    expect(out.products[0].variants[0].in_alert).toBe(false)
  })

  it("reports a single product threshold when every variant agrees", () => {
    const out = buildInventoryPayload({ locationId: LOC, products: [product()], orderedInRange: new Map() })
    expect(out.products[0].threshold).toBe(100)
    expect(out.products[0].threshold_mixed).toBe(false)
  })

  it("reports mixed when variant thresholds differ", () => {
    const p = product()
    p.variants.push({
      id: "var_2",
      title: "Large",
      sku: "RSC-L",
      inventory: [
        {
          id: "iitem_2",
          metadata: { low_stock_threshold: 250 },
          location_levels: [{ location_id: LOC, stocked_quantity: 10, reserved_quantity: 0 }],
          reservation_items: [],
        },
      ],
    } as never)
    const out = buildInventoryPayload({ locationId: LOC, products: [p], orderedInRange: new Map() })
    expect(out.products[0].threshold).toBeNull()
    expect(out.products[0].threshold_mixed).toBe(true)
    expect(out.products[0].total_stock).toBe(510)
  })

  it("reports mixed AND in_alert when one variant has no threshold (null) and the other's is set and breached", () => {
    // This is the real-world trigger: an operator set a threshold on one
    // variant and never touched the others, which readThreshold reports as
    // `null` for the untouched ones — not the same value repeated. The
    // product-level `in_alert` must still fire from the thresholded variant
    // even though the row reads "Mixed" (see inventory-table.tsx AlertCell,
    // which must render the bell + alert colour here, not neutral).
    const p = product()
    // var_1 (existing) keeps threshold 100, stocked 200 -> available 50 -> in_alert
    p.variants[0].inventory[0].location_levels[0].stocked_quantity = 200
    p.variants.push({
      id: "var_2",
      title: "Large",
      sku: "RSC-L",
      inventory: [
        {
          id: "iitem_2",
          metadata: {}, // no low_stock_threshold set -> readThreshold() is null
          location_levels: [{ location_id: LOC, stocked_quantity: 500, reserved_quantity: 0 }],
          reservation_items: [],
        },
      ],
    } as never)
    const out = buildInventoryPayload({ locationId: LOC, products: [p], orderedInRange: new Map() })
    expect(out.products[0].threshold_mixed).toBe(true)
    expect(out.products[0].threshold).toBeNull()
    expect(out.products[0].in_alert).toBe(true)
  })

  it("ignores levels at other stock locations", () => {
    const p = product()
    p.variants[0].inventory[0].location_levels.push({
      location_id: "sloc_other", stocked_quantity: 9999, reserved_quantity: 0,
    })
    const out = buildInventoryPayload({ locationId: LOC, products: [p], orderedInRange: new Map() })
    expect(out.products[0].variants[0].total_stock).toBe(500)
  })

  it("maps ordered_in_range per variant and sums it onto the product", () => {
    const out = buildInventoryPayload({
      locationId: LOC,
      products: [product()],
      orderedInRange: new Map([["var_1", 19000]]),
    })
    expect(out.products[0].variants[0].ordered_in_range).toBe(19000)
    expect(out.products[0].ordered_in_range).toBe(19000)
  })

  it("clamps available at zero rather than reporting a negative", () => {
    const p = product()
    p.variants[0].inventory[0].location_levels[0].stocked_quantity = 0
    const out = buildInventoryPayload({ locationId: LOC, products: [p], orderedInRange: new Map() })
    expect(out.products[0].variants[0].available).toBe(0)
  })

  it("skips variants with no inventory item", () => {
    const p = product()
    p.variants.push({ id: "var_3", title: "Service", sku: null, inventory: [] } as never)
    const out = buildInventoryPayload({ locationId: LOC, products: [p], orderedInRange: new Map() })
    expect(out.products[0].variants).toHaveLength(1)
  })

  it("omits products that have no inventory-managed variants", () => {
    const out = buildInventoryPayload({
      locationId: LOC,
      products: [{ id: "prod_2", title: "Print Setup", categories: [], variants: [] }],
      orderedInRange: new Map(),
    })
    expect(out.products).toHaveLength(0)
  })

  it("reports stats.sampled false when the caller doesn't say the order scan was capped", () => {
    const out = buildInventoryPayload({
      locationId: LOC,
      products: [product()],
      orderedInRange: new Map(),
    })
    expect(out.stats.sampled).toBe(false)
  })

  it("reports stats.sampled false when the caller explicitly says the cap wasn't reached", () => {
    const out = buildInventoryPayload({
      locationId: LOC,
      products: [product()],
      orderedInRange: new Map(),
      sampled: false,
    })
    expect(out.stats.sampled).toBe(false)
  })

  it("reports stats.sampled true when the caller says its order scan hit the cap", () => {
    // route.ts sets this from query.graph's metadata.count exceeding
    // ORDER_SCAN_CAP — buildInventoryPayload just has to carry it through
    // onto the response without ever inventing it independently.
    const out = buildInventoryPayload({
      locationId: LOC,
      products: [product()],
      orderedInRange: new Map(),
      sampled: true,
    })
    expect(out.stats.sampled).toBe(true)
  })

  it("aggregates stats: units_reserved counts staff holds only, not order commitments", () => {
    const p1 = product()
    p1.variants[0].inventory[0].location_levels[0].stocked_quantity = 200
    // p1: total_stock 200, orders_used 120, reserved 30, available 50, threshold 100 -> in_alert
    const p2 = {
      id: "prod_2",
      title: "Mailers",
      categories: [{ name: "Mailers" }],
      variants: [
        {
          id: "var_9",
          title: "Only",
          sku: "MAIL-1",
          inventory: [
            {
              id: "iitem_9",
              metadata: {},
              location_levels: [{ location_id: LOC, stocked_quantity: 40, reserved_quantity: 0 }],
              reservation_items: [],
            },
          ],
        },
      ],
    }
    const out = buildInventoryPayload({ locationId: LOC, products: [p1, p2], orderedInRange: new Map() })
    expect(out.stats).toEqual({
      products_tracked: 2,
      total_stock: 240,
      // 30, not 150 — orders_used (120) must never leak into this figure.
      units_reserved: 30,
      stock_alerts: 1,
      sampled: false,
    })
  })
})

describe("readThreshold", () => {
  // setThreshold (./resolve.ts) clears a threshold by writing "" so Medusa's
  // metadata merge deletes the key — but the key can still be observed as a
  // literal "" in the moment before that merge settles, or if something else
  // writes it directly. Either way it must read back as unset, never as 0.
  it("treats an empty string as unset, not zero", () => {
    expect(readThreshold({ low_stock_threshold: "" })).toBeNull()
  })

  it("treats a whitespace-only string as unset", () => {
    expect(readThreshold({ low_stock_threshold: "   " })).toBeNull()
  })
})
