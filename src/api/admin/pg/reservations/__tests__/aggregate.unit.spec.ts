import {
  CLOSED_AT_KEY,
  CLOSED_BY_KEY,
  HELD_BY_KEY,
  OUTCOME_KEY,
  UNKNOWN_PRODUCT_TITLE,
  buildItemIndex,
  buildReservationsPayload,
  deriveStatus,
  inWindow,
  isLive,
  type ItemIndexEntry,
  type RawReservation,
} from "../aggregate"

const ITEM = "iitem_1"

const ENTRY: ItemIndexEntry = {
  variant_id: "var_1",
  variant_title: "Small",
  sku: "RSC-S",
  product_id: "prod_1",
  product_title: "Standard Shipping Carton",
  category: "RSC Cartons",
}

function index(): Map<string, ItemIndexEntry> {
  return new Map([[ITEM, ENTRY]])
}

function reservation(over: Partial<RawReservation> = {}): RawReservation {
  return {
    id: "res_1",
    inventory_item_id: ITEM,
    location_id: "sloc_1",
    quantity: 500,
    line_item_id: null,
    description: "Client hold",
    metadata: { [HELD_BY_KEY]: "Temp Staff" },
    created_at: "2026-08-04T22:20:00.000Z",
    deleted_at: null,
    ...over,
  }
}

function build(
  reservations: RawReservation[],
  opts: { start?: string; end?: string; orderNumbers?: Map<string, number> } = {}
) {
  return buildReservationsPayload({
    reservations,
    itemIndex: index(),
    orderNumbers: opts.orderNumbers ?? new Map(),
    start: opts.start,
    end: opts.end,
  })
}

describe("deriveStatus — the status Medusa does not store", () => {
  it("reads a live hold with no line item as an active staff hold", () => {
    expect(deriveStatus(reservation())).toBe("active")
  })

  it("reads a live reservation carrying a line item as an order commitment", () => {
    expect(deriveStatus(reservation({ line_item_id: "li_1" }))).toBe("order")
  })

  it("reads our stamped outcome off a soft-deleted row", () => {
    const closed = { deleted_at: "2026-08-06T09:00:00.000Z" }
    expect(
      deriveStatus(
        reservation({ ...closed, metadata: { [OUTCOME_KEY]: "fulfilled" } })
      )
    ).toBe("fulfilled")
    expect(
      deriveStatus(
        reservation({ ...closed, metadata: { [OUTCOME_KEY]: "released" } })
      )
    ).toBe("released")
  })

  it("does NOT claim an outcome Medusa closed on its own", () => {
    // deleteReservationItemsByLineItem soft-deletes an order's reservations
    // when the order is fulfilled or cancelled. Those rows were never stamped
    // by us, so reporting them as "released" would credit an operator with an
    // action they never took.
    expect(
      deriveStatus(
        reservation({
          line_item_id: "li_1",
          deleted_at: "2026-08-06T09:00:00.000Z",
          metadata: null,
        })
      )
    ).toBe("closed")
  })

  it("treats a blank outcome as unstamped, not as a status", () => {
    // "" is Medusa's residue for a cleared metadata key (mergeMetadata).
    expect(
      deriveStatus(
        reservation({
          deleted_at: "2026-08-06T09:00:00.000Z",
          metadata: { [OUTCOME_KEY]: "  " },
        })
      )
    ).toBe("closed")
  })

  it("counts exactly the two live statuses as holding stock", () => {
    expect(isLive("active")).toBe(true)
    expect(isLive("order")).toBe(true)
    expect(isLive("fulfilled")).toBe(false)
    expect(isLive("released")).toBe(false)
    expect(isLive("closed")).toBe(false)
  })
})

describe("stats", () => {
  it("counts only live rows as reserved units", () => {
    const payload = build([
      reservation({ id: "a", quantity: 500 }),
      reservation({ id: "b", quantity: 200, line_item_id: "li_1" }),
      reservation({
        id: "c",
        quantity: 900,
        deleted_at: "2026-08-06T09:00:00.000Z",
        metadata: { [OUTCOME_KEY]: "fulfilled" },
      }),
    ])

    expect(payload.stats).toEqual({
      total: 3,
      active: 2,
      // 900 fulfilled units are gone; counting them would double-report stock
      // that has already left the warehouse.
      units_reserved: 700,
      closed: 1,
    })
  })

  it("reports zeroes for an empty store rather than throwing", () => {
    expect(build([]).stats).toEqual({
      total: 0,
      active: 0,
      units_reserved: 0,
      closed: 0,
    })
  })

  it("treats a non-numeric quantity as zero", () => {
    expect(build([reservation({ quantity: null })]).stats.units_reserved).toBe(0)
  })
})

describe("catalog join", () => {
  it("carries the product, variant and category onto the row", () => {
    const [row] = build([reservation()]).reservations
    expect(row).toMatchObject({
      product_title: "Standard Shipping Carton",
      variant_title: "Small",
      sku: "RSC-S",
      category: "RSC Cartons",
      reason: "Client hold",
      held_by: "Temp Staff",
      quantity: 500,
      status: "active",
    })
  })

  it("still shows a reservation whose product left the catalog", () => {
    // The catalog was re-imported once already; a hold pointing at a dead
    // variant is real reserved stock and must not vanish from the screen.
    const [row] = build([reservation({ inventory_item_id: "gone" })]).reservations
    expect(row.product_title).toBe(UNKNOWN_PRODUCT_TITLE)
    expect(row.product_id).toBeNull()
    expect(row.quantity).toBe(500)
  })

  it("labels an order row with its human order number when resolved", () => {
    const [row] = build([reservation({ line_item_id: "li_9" })], {
      orderNumbers: new Map([["li_9", 1042]]),
    }).reservations
    expect(row.order_display_id).toBe(1042)
  })

  it("renders an order row even when the number could not be resolved", () => {
    const [row] = build([reservation({ line_item_id: "li_9" })]).reservations
    expect(row.status).toBe("order")
    expect(row.order_display_id).toBeNull()
  })

  it("never puts an order number on a staff hold", () => {
    const [row] = build([reservation()], {
      orderNumbers: new Map([["li_9", 1042]]),
    }).reservations
    expect(row.order_display_id).toBeNull()
  })
})

describe("closed_at / closed_by", () => {
  it("prefers our stamp and falls back to Medusa's deleted_at", () => {
    const stamped = build([
      reservation({
        deleted_at: "2026-08-06T09:00:00.000Z",
        metadata: {
          [OUTCOME_KEY]: "released",
          [CLOSED_AT_KEY]: "2026-08-06T08:59:58.000Z",
          [CLOSED_BY_KEY]: "Emmanuel Osei Ntim",
        },
      }),
    ]).reservations[0]
    expect(stamped.closed_at).toBe("2026-08-06T08:59:58.000Z")
    expect(stamped.closed_by).toBe("Emmanuel Osei Ntim")

    const medusaClosed = build([
      reservation({
        line_item_id: "li_1",
        deleted_at: "2026-08-06T09:00:00.000Z",
        metadata: null,
      }),
    ]).reservations[0]
    expect(medusaClosed.closed_at).toBe("2026-08-06T09:00:00.000Z")
    expect(medusaClosed.closed_by).toBeNull()
  })

  it("leaves closed_at null on a live row", () => {
    expect(build([reservation()]).reservations[0].closed_at).toBeNull()
  })
})

describe("the date window", () => {
  it("is inclusive at both ends of the local day", () => {
    expect(inWindow("2026-08-04T00:00:00.000Z", "2026-08-04", "2026-08-04")).toBe(true)
    expect(inWindow("2026-08-04T23:59:59.999Z", "2026-08-04", "2026-08-04")).toBe(true)
    expect(inWindow("2026-08-03T23:59:59.999Z", "2026-08-04", undefined)).toBe(false)
    expect(inWindow("2026-08-05T00:00:00.000Z", undefined, "2026-08-04")).toBe(false)
  })

  it("keeps every row when no window is set", () => {
    expect(inWindow(null)).toBe(true)
    expect(inWindow("2020-01-01T00:00:00.000Z")).toBe(true)
  })

  it("excludes a dateless row ONLY once a window is set", () => {
    // Keeping it would inflate every scoped count with a row that cannot be
    // proved to belong to the window.
    expect(inWindow(null, "2026-08-01")).toBe(false)
  })

  it("scopes the stats to the window, not just the list", () => {
    const payload = build(
      [
        reservation({ id: "in", created_at: "2026-08-04T10:00:00.000Z" }),
        reservation({ id: "out", created_at: "2026-07-01T10:00:00.000Z" }),
      ],
      { start: "2026-08-01", end: "2026-08-31" }
    )
    expect(payload.reservations.map((r) => r.id)).toEqual(["in"])
    expect(payload.stats.total).toBe(1)
    expect(payload.stats.units_reserved).toBe(500)
  })
})

describe("ordering", () => {
  it("returns newest first regardless of input order", () => {
    const payload = build([
      reservation({ id: "old", created_at: "2026-01-01T00:00:00.000Z" }),
      reservation({ id: "new", created_at: "2026-08-04T00:00:00.000Z" }),
      reservation({ id: "mid", created_at: "2026-05-01T00:00:00.000Z" }),
    ])
    expect(payload.reservations.map((r) => r.id)).toEqual(["new", "mid", "old"])
  })

  it("accepts Date instances as well as ISO strings", () => {
    // The module service hands back Date; HTTP hands back strings.
    const [row] = build([
      reservation({ created_at: new Date("2026-08-04T22:20:00.000Z") }),
    ]).reservations
    expect(row.created_at).toBe("2026-08-04T22:20:00.000Z")
  })
})

describe("buildItemIndex", () => {
  it("keys the catalog by inventory item id", () => {
    const built = buildItemIndex([
      {
        id: "prod_1",
        title: "Standard Shipping Carton",
        categories: [{ name: "RSC Cartons" }],
        variants: [
          { id: "var_1", title: "Small", sku: "RSC-S", inventory: [{ id: ITEM }] },
        ],
      },
    ])
    expect(built.get(ITEM)).toEqual(ENTRY)
  })

  it("skips variants with no inventory item — they cannot be reserved", () => {
    // The print-setup service variants are the real case.
    const built = buildItemIndex([
      {
        id: "prod_2",
        title: "Printing Setup Fee",
        categories: null,
        variants: [{ id: "var_svc", title: "One-off", sku: null, inventory: [] }],
      },
    ])
    expect(built.size).toBe(0)
  })
})
