import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"

import { EMAIL_MODULE } from "../../modules/email"
import type { AlertRow } from "../../utils/stock-alert-diff"
import checkStockAlerts, {
  buildAlertRow,
  normalizeAlertedAt,
  planStampWrites,
  type RawProduct,
  type RawVariant,
} from "../stock-alerts"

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

describe("planStampWrites", () => {
  const row = (id: string): AlertRow => ({
    inventoryItemId: id,
    productTitle: "Standard Shipping Carton",
    variantTitle: "Small",
    sku: "RSC-S",
    available: 10,
    threshold: 100,
    alertedAt: null,
  })

  it("stamps crossed rows once the send succeeds to at least one recipient", () => {
    const plan = planStampWrites({
      crossed: [row("a")],
      recovered: [],
      recipientCount: 1,
      sendResult: { sent: true },
    })
    expect(plan.toStamp).toEqual(["a"])
  })

  it("does not stamp crossed rows when there are no recipients", () => {
    const plan = planStampWrites({
      crossed: [row("a")],
      recovered: [],
      recipientCount: 0,
      sendResult: null,
    })
    expect(plan.toStamp).toEqual([])
  })

  it("does not stamp crossed rows when the send failed", () => {
    const plan = planStampWrites({
      crossed: [row("a")],
      recovered: [],
      recipientCount: 1,
      sendResult: { sent: false },
    })
    expect(plan.toStamp).toEqual([])
  })

  it("does not stamp when there was nothing crossed to send in the first place", () => {
    const plan = planStampWrites({
      crossed: [],
      recovered: [],
      recipientCount: 0,
      sendResult: null,
    })
    expect(plan.toStamp).toEqual([])
  })

  it("always clears recovered rows, independent of the send outcome", () => {
    const plan = planStampWrites({
      crossed: [],
      recovered: [row("b")],
      recipientCount: 0,
      sendResult: null,
    })
    expect(plan.toClear).toEqual(["b"])
  })

  it("handles a mixed batch — stamps the delivered crossed row and clears the recovered one", () => {
    const plan = planStampWrites({
      crossed: [row("a")],
      recovered: [row("b")],
      recipientCount: 1,
      sendResult: { sent: true },
    })
    expect(plan.toStamp).toEqual(["a"])
    expect(plan.toClear).toEqual(["b"])
  })
})

describe("checkStockAlerts", () => {
  /** Silent Logger fake — asserts nothing, but must never touch the real
   *  console so test output stays pristine. */
  const silentLogger = () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })

  type FakeEmail = {
    isEnabled: () => boolean
    sendStockAlert: jest.Mock
  }

  type FakeUser = { id: string; email: string | null; deleted_at: string | null }

  /**
   * Minimal container fake: routes `resolve()` to in-memory stand-ins for
   * the logger, the email module, query.graph, and the inventory module —
   * exactly the four seams `checkStockAlerts` touches. No real Medusa app,
   * DB, or SMTP transport involved.
   */
  function makeContainer(opts: {
    /** "unregistered" simulates container.resolve throwing (module not
     *  wired up); omit to skip the email step's try entirely being hit. */
    email: FakeEmail | "unregistered"
    products?: RawProduct[]
    users?: FakeUser[]
  }) {
    const logger = silentLogger()

    const query = {
      graph: jest.fn(async ({ entity }: { entity: string }) => {
        if (entity === "product") return { data: opts.products ?? [] }
        if (entity === "user") return { data: opts.users ?? [] }
        return { data: [] }
      }),
    }

    const inventoryCalls: { id: string; metadata: Record<string, unknown> }[] = []
    const allItems = (opts.products ?? [])
      .flatMap((p) => p.variants ?? [])
      .flatMap((v) => v.inventory ?? [])

    const inventory = {
      retrieveInventoryItem: jest.fn(async (id: string) => {
        const item = allItems.find((i) => i.id === id)
        return { metadata: item?.metadata ?? {} }
      }),
      updateInventoryItems: jest.fn(
        async (input: { id: string; metadata: Record<string, unknown> }[]) => {
          inventoryCalls.push(...input)
          return input
        }
      ),
    }

    const container = {
      resolve: (key: unknown) => {
        if (key === ContainerRegistrationKeys.LOGGER) return logger
        if (key === EMAIL_MODULE) {
          if (opts.email === "unregistered") {
            throw new Error("email module not registered")
          }
          return opts.email
        }
        if (key === ContainerRegistrationKeys.QUERY) return query
        if (key === Modules.INVENTORY) return inventory
        throw new Error(`unexpected container.resolve(${String(key)})`)
      },
    } as unknown as MedusaContainer

    return { container, query, inventory, inventoryCalls, logger }
  }

  const crossedProduct = (): RawProduct => ({
    id: "prod_1",
    title: "Standard Shipping Carton",
    variants: [
      {
        id: "variant_1",
        title: "Small",
        sku: "RSC-S",
        inventory: [
          {
            id: "iitem_1",
            metadata: { low_stock_threshold: 100 },
            location_levels: [{ stocked_quantity: 50 }],
            reservation_items: [],
          },
        ],
      },
    ],
  })

  const recoveredProduct = (): RawProduct => ({
    id: "prod_2",
    title: "Mailer Box",
    variants: [
      {
        id: "variant_2",
        title: "Medium",
        sku: "MB-M",
        inventory: [
          {
            id: "iitem_2",
            metadata: {
              low_stock_threshold: 50,
              low_stock_alerted_at: "2026-07-28T09:00:00.000Z",
            },
            location_levels: [{ stocked_quantity: 500 }],
            reservation_items: [],
          },
        ],
      },
    ],
  })

  const admin: FakeUser = { id: "u1", email: "admin@packaginggeneral.com", deleted_at: null }

  it("does nothing when the email module is disabled — no scan, no stamp", async () => {
    const sendStockAlert = jest.fn()
    const { container, query, inventory } = makeContainer({
      email: { isEnabled: () => false, sendStockAlert },
      products: [crossedProduct()],
      users: [admin],
    })

    await checkStockAlerts(container)

    expect(query.graph).not.toHaveBeenCalled()
    expect(sendStockAlert).not.toHaveBeenCalled()
    expect(inventory.updateInventoryItems).not.toHaveBeenCalled()
  })

  it("does nothing when the email module isn't registered at all", async () => {
    const { container, query, inventory } = makeContainer({ email: "unregistered" })

    await checkStockAlerts(container)

    expect(query.graph).not.toHaveBeenCalled()
    expect(inventory.updateInventoryItems).not.toHaveBeenCalled()
  })

  it("does not stamp a newly-crossed row when there are no admin recipients", async () => {
    const sendStockAlert = jest.fn()
    const { container, inventory } = makeContainer({
      email: { isEnabled: () => true, sendStockAlert },
      products: [crossedProduct()],
      users: [],
    })

    await checkStockAlerts(container)

    expect(sendStockAlert).not.toHaveBeenCalled()
    expect(inventory.updateInventoryItems).not.toHaveBeenCalled()
  })

  it("does not stamp a newly-crossed row when the send fails", async () => {
    const sendStockAlert = jest.fn().mockResolvedValue({ sent: false, error: "smtp down" })
    const { container, inventory } = makeContainer({
      email: { isEnabled: () => true, sendStockAlert },
      products: [crossedProduct()],
      users: [admin],
    })

    await checkStockAlerts(container)

    expect(sendStockAlert).toHaveBeenCalledTimes(1)
    expect(inventory.updateInventoryItems).not.toHaveBeenCalled()
  })

  it("stamps a newly-crossed row with a fresh, non-empty ISO timestamp once the send succeeds", async () => {
    const sendStockAlert = jest.fn().mockResolvedValue({ sent: true })
    const { container, inventory, inventoryCalls } = makeContainer({
      email: { isEnabled: () => true, sendStockAlert },
      products: [crossedProduct()],
      users: [admin],
    })

    await checkStockAlerts(container)

    expect(sendStockAlert).toHaveBeenCalledTimes(1)
    expect(inventory.updateInventoryItems).toHaveBeenCalledTimes(1)
    expect(inventoryCalls).toHaveLength(1)
    expect(inventoryCalls[0].id).toBe("iitem_1")
    const stamp = inventoryCalls[0].metadata.low_stock_alerted_at
    expect(typeof stamp).toBe("string")
    expect(stamp).not.toBe("")
    expect(() => new Date(stamp as string).toISOString()).not.toThrow()
    // The threshold must survive alongside the new stamp.
    expect(inventoryCalls[0].metadata.low_stock_threshold).toBe(100)
  })

  it("clears a recovered row's stamp with the empty-string sentinel, not delete", async () => {
    const sendStockAlert = jest.fn()
    const { container, inventory, inventoryCalls } = makeContainer({
      email: { isEnabled: () => true, sendStockAlert },
      products: [recoveredProduct()],
      users: [],
    })

    await checkStockAlerts(container)

    // Nothing newly crossed in this run, so no send was ever attempted.
    expect(sendStockAlert).not.toHaveBeenCalled()
    expect(inventory.updateInventoryItems).toHaveBeenCalledTimes(1)
    expect(inventoryCalls[0].id).toBe("iitem_2")
    expect(inventoryCalls[0].metadata.low_stock_alerted_at).toBe("")
    // The key must still be PRESENT (just blank) — a `delete`d key would be
    // silently restored by Medusa's metadata merge, which is exactly the
    // defect this job's stampAlerts was written to avoid.
    expect("low_stock_alerted_at" in inventoryCalls[0].metadata).toBe(true)
    expect(inventoryCalls[0].metadata.low_stock_threshold).toBe(50)
  })

  it("does nothing when no threshold has been crossed or recovered", async () => {
    const healthyProduct: RawProduct = {
      id: "prod_3",
      title: "Healthy Stock",
      variants: [
        {
          id: "variant_3",
          title: "Only",
          inventory: [
            {
              id: "iitem_3",
              metadata: { low_stock_threshold: 10 },
              location_levels: [{ stocked_quantity: 500 }],
              reservation_items: [],
            },
          ],
        },
      ],
    }
    const sendStockAlert = jest.fn()
    const { container, inventory } = makeContainer({
      email: { isEnabled: () => true, sendStockAlert },
      products: [healthyProduct],
      users: [admin],
    })

    await checkStockAlerts(container)

    expect(sendStockAlert).not.toHaveBeenCalled()
    expect(inventory.updateInventoryItems).not.toHaveBeenCalled()
  })
})
