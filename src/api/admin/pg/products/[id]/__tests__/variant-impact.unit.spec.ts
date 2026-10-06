import {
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

  describe("ordered — refused with the client's message; carts no longer block", () => {
    it("does NOT block a variant that is only in carts (2026-10-06)", () => {
      const report = summariseImpact([
        clean({ cart_line_count: 1, cart_quantity: 2, stocked_quantity: 9 }),
      ])
      expect(report.blockers).toEqual([])
      // Its stock is still the operator's to confirm writing off.
      expect(report.requires_confirmation).toBe(true)
    })

    it("an ordered variant is blocked and never merely confirmed", () => {
      const report = summariseImpact([
        clean({ order_line_count: 1, stocked_quantity: 9 }),
      ])
      expect(report.blockers).toEqual([VARIANT_IN_USE_MESSAGE])
      // A blocked save must NOT also be offered a confirmation — confirming it
      // would still be refused, which reads as the button not working.
      expect(report.requires_confirmation).toBe(false)
    })

    it("blocks a variant that has ever been ordered, even with no stock", () => {
      const report = summariseImpact([clean({ order_line_count: 3 })])
      expect(report.blockers).toEqual([VARIANT_IN_USE_MESSAGE])
      expect(report.stock_at_risk).toBe(0)
    })

    it("says it once, however many variants are in use", () => {
      const report = summariseImpact([
        clean({ order_line_count: 1 }),
        clean({ label: "48mm / Clear", cart_line_count: 2 }),
        clean({ label: "72mm / Clear", order_line_count: 1, cart_line_count: 1 }),
      ])
      expect(report.blockers).toEqual([VARIANT_IN_USE_MESSAGE])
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

    it("leads with the in-use message when a variant has also been ordered", () => {
      const report = summariseImpact([
        clean({ order_line_count: 1, reservation_count: 1, reserved_quantity: 5 }),
      ])
      expect(report.blockers[0]).toBe(VARIANT_IN_USE_MESSAGE)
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
