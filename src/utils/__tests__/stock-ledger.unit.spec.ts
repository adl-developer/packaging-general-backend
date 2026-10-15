import {
  StaleStockError,
  adjustStock,
  clampDelta,
  fulfillmentMovements,
  reconcileLevel,
} from "../stock-ledger"

const ITEM = "iitem_1"
const LOC = "sloc_1"

/** Fake container: inventory module with one level (or none) + ledger module. */
function fake(stocked: number | null) {
  let level = stocked
  const recorded: Record<string, unknown>[] = []
  const inventory = {
    listInventoryLevels: jest.fn(async () =>
      level === null ? [] : [{ id: "ilev_1", stocked_quantity: level }]
    ),
    adjustInventory: jest.fn(async (_i: string, _l: string, n: number) => {
      level = (level ?? 0) + n
      return { stocked_quantity: level }
    }),
    createInventoryLevels: jest.fn(async (rows: { stocked_quantity: number }[]) => {
      level = rows[0].stocked_quantity
      return rows
    }),
  }
  const ledger = {
    createStockMovements: jest.fn(async (rows: Record<string, unknown>[]) => {
      recorded.push(...rows)
      return rows
    }),
  }
  const logger = { warn: jest.fn() }
  const container = {
    resolve: (key: string) =>
      key === "inventory" ? inventory : key === "stock_ledger" ? ledger : logger,
  }
  return { container: container as any, inventory, ledger, recorded, level: () => level }
}

describe("clampDelta", () => {
  it("never lets stock go below zero", () => {
    expect(clampDelta(5, -20)).toBe(-5)
    expect(clampDelta(0, -3)).toBe(0)
    expect(clampDelta(10, 7)).toBe(7)
  })
})

describe("adjustStock", () => {
  it("adjusts RELATIVELY and records the movement with the exact level after", async () => {
    const f = fake(1890)
    const r = await adjustStock(f.container, {
      inventoryItemId: ITEM,
      locationId: LOC,
      delta: -20,
      kind: "adjustment",
      note: "Opening count correction",
      actor: { id: "user_1", name: "Ama" },
      sku: "PG-B",
    })
    expect(r).toEqual({ before: 1890, after: 1870, applied: -20 })
    expect(f.inventory.adjustInventory).toHaveBeenCalledWith(ITEM, LOC, -20)
    expect(f.recorded).toEqual([
      expect.objectContaining({
        inventory_item_id: ITEM,
        location_id: LOC,
        sku: "PG-B",
        kind: "adjustment",
        change: -20,
        stocked_after: 1870,
        note: "Opening count correction",
        actor_id: "user_1",
        actor_name: "Ama",
      }),
    ])
  })

  it("refuses with StaleStockError when the level moved since the page showed it", async () => {
    const f = fake(1880)
    await expect(
      adjustStock(f.container, {
        inventoryItemId: ITEM, locationId: LOC, delta: 5, expectedBefore: 1890, kind: "adjustment",
      })
    ).rejects.toMatchObject({ name: "StaleStockError", current: 1880, seen: 1890 })
    expect(f.inventory.adjustInventory).not.toHaveBeenCalled()
    expect(f.recorded).toEqual([])
  })

  it("passes the stale check when the level is unchanged", async () => {
    const f = fake(100)
    const r = await adjustStock(f.container, {
      inventoryItemId: ITEM, locationId: LOC, delta: 5, expectedBefore: 100, kind: "adjustment",
    })
    expect(r.after).toBe(105)
  })

  it("floors at zero and records only what was actually taken", async () => {
    const f = fake(3)
    const r = await adjustStock(f.container, { inventoryItemId: ITEM, locationId: LOC, delta: -10, kind: "adjustment" })
    expect(r).toEqual({ before: 3, after: 0, applied: -3 })
    expect(f.recorded[0]).toMatchObject({ change: -3, stocked_after: 0 })
  })

  it("writes and records nothing when there is nothing to take", async () => {
    const f = fake(0)
    const r = await adjustStock(f.container, { inventoryItemId: ITEM, locationId: LOC, delta: -4, kind: "adjustment" })
    expect(r).toEqual({ before: 0, after: 0, applied: 0 })
    expect(f.inventory.adjustInventory).not.toHaveBeenCalled()
    expect(f.recorded).toEqual([])
  })

  it("creates the level when none exists yet", async () => {
    const f = fake(null)
    const r = await adjustStock(f.container, { inventoryItemId: ITEM, locationId: LOC, delta: 12, kind: "adjustment" })
    expect(r).toEqual({ before: 0, after: 12, applied: 12 })
    expect(f.inventory.createInventoryLevels).toHaveBeenCalled()
    expect(f.recorded[0]).toMatchObject({ change: 12, stocked_after: 12 })
  })

  it("still returns the stock change when the ledger write fails (history is best-effort)", async () => {
    const f = fake(50)
    f.ledger.createStockMovements.mockRejectedValueOnce(new Error("db down"))
    const r = await adjustStock(f.container, { inventoryItemId: ITEM, locationId: LOC, delta: 1, kind: "adjustment" })
    expect(r.after).toBe(51)
  })

  it("StaleStockError is a real Error subclass", () => {
    const e = new StaleStockError(5, 7)
    expect(e).toBeInstanceOf(Error)
    expect(e.message).toMatch(/7.*5/)
  })
})

describe("reconcileLevel", () => {
  it("writes a baseline when a level has no history yet", () => {
    expect(reconcileLevel(1870, [])).toEqual({ kind: "baseline", change: 0, stocked_after: 1870 })
  })

  it("is quiet when the last known level plus later changes equals the stock", () => {
    expect(
      reconcileLevel(1840, [
        { change: 0, stocked_after: 1870 },
        { change: -10, stocked_after: null },
        { change: -20, stocked_after: null },
      ])
    ).toBeNull()
  })

  it("starts from the LAST exact anchor, not the first", () => {
    expect(
      reconcileLevel(95, [
        { change: 0, stocked_after: 50 },
        { change: -5, stocked_after: null },
        { change: 50, stocked_after: 100 },
        { change: -5, stocked_after: null },
      ])
    ).toBeNull()
  })

  it("records the gap as unexplained when something moved stock off the books", () => {
    expect(
      reconcileLevel(2000, [
        { change: 0, stocked_after: 1870 },
        { change: -10, stocked_after: null },
      ])
    ).toEqual({ kind: "unexplained", change: 140, stocked_after: 2000 })
  })

  it("with only event rows (no anchor), sums from zero", () => {
    expect(reconcileLevel(-10, [{ change: -10, stocked_after: null }])).toBeNull()
  })
})

describe("fulfillmentMovements", () => {
  const fulfillment = {
    id: "ful_1",
    location_id: LOC,
    items: [
      { inventory_item_id: ITEM, quantity: 10, sku: "PG-B" },
      { inventory_item_id: null, quantity: 1, sku: "" }, // platform-fee service line
    ],
  }
  const order = { id: "order_1", display_id: 33, custom_display_id: "PG-ORD-AKMCVD" }

  it("a dispatch deducts each stocked item, skipping service lines", () => {
    expect(fulfillmentMovements({ fulfillment, order, cancelled: false })).toEqual([
      {
        inventory_item_id: ITEM,
        location_id: LOC,
        sku: "PG-B",
        kind: "sale_dispatched",
        change: -10,
        stocked_after: null,
        actor_name: "System",
        order_id: "order_1",
        order_display_id: 33,
        order_number: "PG-ORD-AKMCVD",
        fulfillment_id: "ful_1",
      },
    ])
  })

  it("a cancelled dispatch returns the stock", () => {
    const [row] = fulfillmentMovements({ fulfillment, order, cancelled: true })
    expect(row).toMatchObject({ kind: "dispatch_cancelled", change: 10 })
  })

  it("survives a missing order record", () => {
    const [row] = fulfillmentMovements({ fulfillment, order: null, cancelled: false })
    expect(row).toMatchObject({ order_id: null, order_display_id: null, order_number: null })
  })
})
