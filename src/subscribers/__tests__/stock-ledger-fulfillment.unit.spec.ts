import handler, { config } from "../stock-ledger-fulfillment"

function container(opts: { existing?: { inventory_item_id: string }[] } = {}) {
  const created: Record<string, unknown>[] = []
  const graph = jest.fn(async ({ entity }: { entity: string }) => {
    if (entity === "fulfillment") {
      return {
        data: [
          {
            id: "ful_1",
            location_id: "sloc_1",
            items: [
              { inventory_item_id: "iitem_B", quantity: 10, sku: "PG-B" },
              { inventory_item_id: null, quantity: 1, sku: "" },
            ],
          },
        ],
      }
    }
    return { data: [{ id: "order_1", display_id: 33, custom_display_id: "PG-ORD-AKMCVD" }] }
  })
  const ledger = {
    listStockMovements: jest.fn(async () => opts.existing ?? []),
    createStockMovements: jest.fn(async (rows: Record<string, unknown>[]) => {
      created.push(...rows)
      return rows
    }),
  }
  const logger = { warn: jest.fn() }
  const c = {
    resolve: (k: string) => (k === "query" ? { graph } : k === "stock_ledger" ? ledger : logger),
  }
  return { c: c as any, created, ledger, logger }
}

const event = (name: string) => ({
  name,
  data: { order_id: "order_1", fulfillment_id: "ful_1" },
})

describe("stock-ledger-fulfillment subscriber", () => {
  it("listens to fulfilment created AND cancelled", () => {
    expect(config.event).toEqual(["order.fulfillment_created", "order.fulfillment_canceled"])
  })

  it("records a dispatch as a deduction per stocked item, with the order", async () => {
    const t = container()
    await handler({ event: event("order.fulfillment_created"), container: t.c } as any)
    expect(t.created).toEqual([
      expect.objectContaining({
        inventory_item_id: "iitem_B",
        kind: "sale_dispatched",
        change: -10,
        order_display_id: 33,
        order_number: "PG-ORD-AKMCVD",
        fulfillment_id: "ful_1",
      }),
    ])
  })

  it("records a cancelled dispatch as stock returned", async () => {
    const t = container()
    await handler({ event: event("order.fulfillment_canceled"), container: t.c } as any)
    expect(t.created[0]).toMatchObject({ kind: "dispatch_cancelled", change: 10 })
  })

  it("is idempotent: a redelivered event records nothing twice", async () => {
    const t = container({ existing: [{ inventory_item_id: "iitem_B" }] })
    await handler({ event: event("order.fulfillment_created"), container: t.c } as any)
    expect(t.ledger.createStockMovements).not.toHaveBeenCalled()
    expect(t.ledger.listStockMovements).toHaveBeenCalledWith({
      fulfillment_id: "ful_1",
      kind: "sale_dispatched",
    })
  })

  it("never throws (history must not break the order flow)", async () => {
    const t = container()
    t.ledger.listStockMovements.mockRejectedValueOnce(new Error("db down"))
    await expect(
      handler({ event: event("order.fulfillment_created"), container: t.c } as any)
    ).resolves.toBeUndefined()
    expect(t.logger.warn).toHaveBeenCalled()
  })
})
