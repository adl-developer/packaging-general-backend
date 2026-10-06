import {
  confirmationMessage,
  skuChangedIds,
  summariseImpact,
  VARIANT_IN_USE_MESSAGE,
  type VariantImpact,
} from "../variant-impact"

const clean = (over: Partial<VariantImpact> = {}): VariantImpact => ({
  label: "24mm / Clear",
  variant_id: "variant_1",
  sku: "PG-ACC-001",
  stocked_quantity: 0,
  reserved_quantity: 0,
  reservation_count: 0,
  cart_line_count: 0,
  cart_quantity: 0,
  order_line_count: 0,
  ...over,
})

// Client rule 2026-10-02, narrowed 2026-10-06: a variant that has EVER been
// ORDERED cannot be deleted or structurally edited. Being in an open cart no
// longer blocks (the save removes it from those carts). One fixed sentence.
describe("VARIANT_IN_USE_MESSAGE", () => {
  it("is the client's wording, without the cart clause", () => {
    expect(VARIANT_IN_USE_MESSAGE).toBe(
      "This product has been ordered by a customer already. Please create a new one to accommodate your changes."
    )
  })
})

describe("skuChangedIds", () => {
  const stored = { v1: "PG-ACC-001", v2: "PG-ACC-002" }

  it("lists only matched variants whose SKU actually changed", () => {
    expect(
      skuChangedIds(
        [
          { id: "v1", sku: "PG-ACC-001" },
          { id: "v2", sku: "PG-ACC-002-NEW" },
        ],
        stored
      )
    ).toEqual(["v2"])
  })

  it("ignores surrounding whitespace, which the form trims anyway", () => {
    expect(skuChangedIds([{ id: "v1", sku: " PG-ACC-001 " }], stored)).toEqual([])
  })

  it("treats a variant with no stored SKU as changed when one is set", () => {
    expect(skuChangedIds([{ id: "v3", sku: "PG-NEW" }], stored)).toEqual(["v3"])
  })
})

/**
 * The rule this encodes: OTHER PEOPLE'S CLAIMS are refused, THE OPERATOR'S OWN
 * STOCK is confirmable. Medusa's admin makes neither distinction — it deletes
 * a variant, its inventory item and its stocked quantity on a generic "this
 * cannot be undone", and never looks at reservations or carts at all.
 */
describe("summariseImpact", () => {
  it("proceeds silently when nothing is at stake", () => {
    const report = summariseImpact([clean()])
    expect(report.blockers).toEqual([])
    expect(report.requires_confirmation).toBe(false)
    expect(report.stock_at_risk).toBe(0)
  })

  it("nothing removed is nothing to check", () => {
    expect(summariseImpact([])).toEqual({
      removed: [],
      archived: [],
      deleted: [],
      blockers: [],
      requires_confirmation: false,
      stock_at_risk: 0,
    })
  })

  describe("stock — the operator's own, so confirmable", () => {
    it("asks for confirmation and reports the exact unit count", () => {
      const report = summariseImpact([clean({ stocked_quantity: 42 })])
      expect(report.blockers).toEqual([])
      expect(report.requires_confirmation).toBe(true)
      expect(report.stock_at_risk).toBe(42)
    })

    it("sums stock across every variant being removed", () => {
      const report = summariseImpact([
        clean({ stocked_quantity: 10 }),
        clean({ label: "48mm / Clear", stocked_quantity: 5 }),
      ])
      expect(report.stock_at_risk).toBe(15)
    })

    it("ignores a negative stocked quantity rather than crediting it", () => {
      // Oversold stock reads negative. It must not cancel out a sibling
      // variant's real stock and turn a destructive save into a silent one.
      const report = summariseImpact([
        clean({ stocked_quantity: -3 }),
        clean({ label: "48mm / Clear", stocked_quantity: 8 }),
      ])
      expect(report.stock_at_risk).toBe(8)
      expect(report.requires_confirmation).toBe(true)
    })
  })

  // 2026-10-06 (client, archive-and-replace): an ordered variant the form
  // drops is ARCHIVED, not refused and not deleted. It keeps its stock, SKU
  // and order links; the operator only confirms. Carts never block.
  describe("ordered — archived instead of deleted", () => {
    it("does NOT block a variant that is only in carts", () => {
      const report = summariseImpact([
        clean({ cart_line_count: 1, cart_quantity: 2, stocked_quantity: 9 }),
      ])
      expect(report.blockers).toEqual([])
      expect(report.deleted).toHaveLength(1)
      expect(report.requires_confirmation).toBe(true)
    })

    it("archives an ordered variant instead of blocking", () => {
      const report = summariseImpact([
        clean({ order_line_count: 1, stocked_quantity: 9 }),
      ])
      expect(report.blockers).toEqual([])
      expect(report.archived.map((i) => i.label)).toEqual(["24mm / Clear"])
      expect(report.deleted).toEqual([])
    })

    it("keeps an archived variant's stock out of the write-off", () => {
      const report = summariseImpact([
        clean({ order_line_count: 1, stocked_quantity: 9 }),
        clean({ label: "48mm / Clear", stocked_quantity: 4 }),
      ])
      expect(report.stock_at_risk).toBe(4)
    })

    it("still asks for confirmation when only archiving, with no stock lost", () => {
      const report = summariseImpact([clean({ order_line_count: 3 })])
      expect(report.stock_at_risk).toBe(0)
      expect(report.requires_confirmation).toBe(true)
    })

    it("splits a mixed removal into archived and deleted", () => {
      const report = summariseImpact([
        clean({ order_line_count: 1 }),
        clean({ label: "48mm / Clear", cart_line_count: 2 }),
      ])
      expect(report.archived.map((i) => i.label)).toEqual(["24mm / Clear"])
      expect(report.deleted.map((i) => i.label)).toEqual(["48mm / Clear"])
    })
  })

  describe("reservations — someone else's, so refused", () => {
    it("blocks and says where to go and release them", () => {
      const report = summariseImpact([
        clean({ reservation_count: 2, reserved_quantity: 30 }),
      ])
      expect(report.blockers).toHaveLength(1)
      expect(report.blockers[0]).toContain("2 open reservations")
      expect(report.blockers[0]).toContain("30 units")
      expect(report.blockers[0]).toContain("Reservations screen")
    })

    it("does not block an ordered variant's holds: archiving keeps its inventory", () => {
      const report = summariseImpact([
        clean({ order_line_count: 1, reservation_count: 1, reserved_quantity: 5 }),
      ])
      expect(report.blockers).toEqual([])
      expect(report.archived).toHaveLength(1)
    })

    it("does not block on reserved_quantity alone", () => {
      // The level figure can lag behind the rows. The ROW COUNT is what says
      // there is a hold to release, so a stale quantity must not invent one.
      const report = summariseImpact([
        clean({ reserved_quantity: 12, reservation_count: 0 }),
      ])
      expect(report.blockers).toEqual([])
    })
  })

  describe("an unmatched variant", () => {
    it("blocks — unknown cost is not the same as no cost", () => {
      const report = summariseImpact([
        clean({ variant_id: null, sku: null, stocked_quantity: 0 }),
      ])
      expect(report.blockers).toHaveLength(1)
      expect(report.blockers[0]).toContain("could not be matched")
    })

    it("does not also report carts or stock it could not read", () => {
      // With no variant id every figure defaults to 0, so reporting them would
      // state "0 units of stock" about a variant nobody looked up.
      const report = summariseImpact([clean({ variant_id: null })])
      expect(report.blockers).toHaveLength(1)
      expect(report.requires_confirmation).toBe(false)
    })
  })

  it("never names the payment provider or another dashboard", () => {
    const report = summariseImpact([
      clean({ variant_id: null }),
      clean({ label: "48mm", cart_line_count: 1, reservation_count: 1 }),
    ])
    for (const blocker of report.blockers) {
      expect(blocker).not.toMatch(/medusa/i)
    }
  })
})

describe("confirmationMessage", () => {
  it("names deletions with their stock and archives separately", () => {
    const report = summariseImpact([
      clean({ order_line_count: 2, stocked_quantity: 50 }),
      clean({ label: "48mm / Clear", stocked_quantity: 1 }),
    ])
    expect(confirmationMessage(report)).toBe(
      "1 variant will be deleted, writing off 1 unit of stock; 1 variant customers have ordered will be archived and kept for order history. Confirm to continue."
    )
  })

  it("mentions only archiving when nothing is deleted", () => {
    const report = summariseImpact([clean({ order_line_count: 1 }), clean({ label: "B", order_line_count: 1 })])
    expect(confirmationMessage(report)).toBe(
      "2 variants customers have ordered will be archived and kept for order history. Confirm to continue."
    )
  })
})
