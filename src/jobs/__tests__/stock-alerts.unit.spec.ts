import { buildAlertRow, normalizeAlertedAt, type RawVariant } from "../stock-alerts"

describe("normalizeAlertedAt", () => {
  it("passes through a real ISO timestamp", () => {
    expect(normalizeAlertedAt("2026-07-29T10:00:00.000Z")).toBe(
      "2026-07-29T10:00:00.000Z"
    )
  })

  it("treats undefined as no stamp", () => {
    expect(normalizeAlertedAt(undefined)).toBeNull()
  })

  it("treats an empty string as no stamp — the setThreshold/stampAlerts clear sentinel", () => {
    expect(normalizeAlertedAt("")).toBeNull()
  })

  it("treats a whitespace-only string as no stamp", () => {
    expect(normalizeAlertedAt("   ")).toBeNull()
  })

  it("treats a non-string value as no stamp", () => {
    expect(normalizeAlertedAt(12345)).toBeNull()
  })
})

describe("buildAlertRow", () => {
  const variant = (over: Partial<RawVariant> = {}): RawVariant => ({
    id: "variant_1",
    title: "Small",
    sku: "RSC-S",
    inventory: [
      {
        id: "iitem_1",
        metadata: { low_stock_threshold: 100 },
        location_levels: [{ stocked_quantity: 80 }],
        reservation_items: [{ quantity: 10 }],
      },
    ],
    ...over,
  })

  it("builds a row when a threshold is set", () => {
    const row = buildAlertRow("Standard Shipping Carton", variant())
    expect(row).toEqual({
      inventoryItemId: "iitem_1",
      productTitle: "Standard Shipping Carton",
      variantTitle: "Small",
      sku: "RSC-S",
      available: 70,
      threshold: 100,
      alertedAt: null,
    })
  })

  it("returns null when no inventory item exists — not stock-managed", () => {
    expect(buildAlertRow("Print Setup", variant({ inventory: [] }))).toBeNull()
  })

  it("returns null when no threshold is set — never alert on it", () => {
    const row = variant({
      inventory: [
        {
          id: "iitem_1",
          metadata: {},
          location_levels: [{ stocked_quantity: 0 }],
          reservation_items: [],
        },
      ],
    })
    expect(buildAlertRow("Standard Shipping Carton", row)).toBeNull()
  })

  it("clamps available at zero when reservations exceed stock", () => {
    const row = buildAlertRow(
      "Standard Shipping Carton",
      variant({
        inventory: [
          {
            id: "iitem_1",
            metadata: { low_stock_threshold: 5 },
            location_levels: [{ stocked_quantity: 10 }],
            reservation_items: [{ quantity: 999 }],
          },
        ],
      })
    )
    expect(row?.available).toBe(0)
  })

  it("counts both order commitments and staff holds against availability", () => {
    // diffAlerts/aggregate.ts separate order-vs-staff reservations, but the
    // alert job sums ALL reservation quantities regardless of line_item_id —
    // every reservation reduces what is actually sellable.
    const row = buildAlertRow(
      "Standard Shipping Carton",
      variant({
        inventory: [
          {
            id: "iitem_1",
            metadata: { low_stock_threshold: 100 },
            location_levels: [{ stocked_quantity: 100 }],
            reservation_items: [{ quantity: 20 }, { quantity: 30 }],
          },
        ],
      })
    )
    expect(row?.available).toBe(50)
  })

  it("carries a blank alerted-at stamp through as null, not the raw string", () => {
    const row = buildAlertRow(
      "Standard Shipping Carton",
      variant({
        inventory: [
          {
            id: "iitem_1",
            metadata: { low_stock_threshold: 100, low_stock_alerted_at: "" },
            location_levels: [{ stocked_quantity: 10 }],
            reservation_items: [],
          },
        ],
      })
    )
    expect(row?.alertedAt).toBeNull()
  })

  it("carries a real alerted-at stamp through unchanged", () => {
    const row = buildAlertRow(
      "Standard Shipping Carton",
      variant({
        inventory: [
          {
            id: "iitem_1",
            metadata: {
              low_stock_threshold: 100,
              low_stock_alerted_at: "2026-07-29T10:00:00.000Z",
            },
            location_levels: [{ stocked_quantity: 10 }],
            reservation_items: [],
          },
        ],
      })
    )
    expect(row?.alertedAt).toBe("2026-07-29T10:00:00.000Z")
  })
})
