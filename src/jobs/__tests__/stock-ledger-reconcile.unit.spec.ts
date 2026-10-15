import job, { config } from "../stock-ledger-reconcile"

const OLD = new Date(Date.now() - 60 * 60 * 1000).toISOString()
const FRESH = new Date().toISOString()

function container(levels: Record<string, unknown>[], history: Record<string, { change: number; stocked_after: number | null }[]>) {
  const created: Record<string, unknown>[] = []
  const inventory = {
    listInventoryLevels: jest.fn(async () => levels),
    listInventoryItems: jest.fn(async () => [
      { id: "iitem_A", sku: "PG-A" },
      { id: "iitem_B", sku: "PG-B" },
    ]),
  }
  const ledger = {
    listStockMovements: jest.fn(async (f: { inventory_item_id: string }) => history[f.inventory_item_id] ?? []),
    createStockMovements: jest.fn(async (rows: Record<string, unknown>[]) => {
      created.push(...rows)
      return rows
    }),
  }
  const logger = { warn: jest.fn(), info: jest.fn() }
  const c = { resolve: (k: string) => (k === "inventory" ? inventory : k === "stock_ledger" ? ledger : logger) }
  return { c: c as any, created }
}

describe("stock-ledger-reconcile job", () => {
  it("is a named hourly job", () => {
    expect(config).toEqual({ name: "stock-ledger-reconcile", schedule: "20 * * * *" })
  })

  it("writes a baseline for a level with no history, and an unexplained row for a gap", async () => {
    const t = container(
      [
        { inventory_item_id: "iitem_A", location_id: "sloc_1", stocked_quantity: 1870, updated_at: OLD },
        { inventory_item_id: "iitem_B", location_id: "sloc_1", stocked_quantity: 500, updated_at: OLD },
      ],
      { iitem_B: [{ change: 0, stocked_after: 480 }] }
    )
    await job(t.c)
    expect(t.created).toEqual([
      expect.objectContaining({ inventory_item_id: "iitem_A", sku: "PG-A", kind: "baseline", change: 0, stocked_after: 1870 }),
      expect.objectContaining({ inventory_item_id: "iitem_B", sku: "PG-B", kind: "unexplained", change: 20, stocked_after: 500 }),
    ])
  })

  it("leaves a level alone when its history adds up", async () => {
    const t = container(
      [{ inventory_item_id: "iitem_B", location_id: "sloc_1", stocked_quantity: 470, updated_at: OLD }],
      { iitem_B: [{ change: 0, stocked_after: 480 }, { change: -10, stocked_after: null }] }
    )
    await job(t.c)
    expect(t.created).toEqual([])
  })

  it("skips a level changed in the last 10 minutes (its dispatch row may still be on the way)", async () => {
    const t = container(
      [{ inventory_item_id: "iitem_A", location_id: "sloc_1", stocked_quantity: 1860, updated_at: FRESH }],
      { iitem_A: [{ change: 0, stocked_after: 1870 }] }
    )
    await job(t.c)
    expect(t.created).toEqual([])
  })
})
