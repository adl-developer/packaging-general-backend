import { orderItemQuantity, orderItemUnitPrice } from "../order-items"

/**
 * Guards the Medusa v2 order-item gotcha: on a raw `query.graph` order, the
 * per-order quantity and version-specific unit_price live on `item.detail`
 * (the OrderItem), NOT directly on the item. Reading the top-level fields
 * yields `undefined` → "Qty undefined" / NaN line totals. These helpers must
 * prefer `detail`, mirroring @medusajs/order transform-order.js.
 */
describe("order-item graph helpers", () => {
  describe("orderItemQuantity", () => {
    it("reads quantity from detail (the real per-order source)", () => {
      expect(orderItemQuantity({ detail: { quantity: 3 } })).toBe(3)
    })

    it("prefers detail.quantity over any top-level quantity", () => {
      expect(
        orderItemQuantity({ quantity: 1, detail: { quantity: 5 } })
      ).toBe(5)
    })

    it("falls back to top-level quantity when detail is absent", () => {
      expect(orderItemQuantity({ quantity: 2 })).toBe(2)
    })

    it("returns 0 (never NaN/undefined) when nothing is present", () => {
      expect(orderItemQuantity({})).toBe(0)
      expect(orderItemQuantity(null)).toBe(0)
      expect(orderItemQuantity(undefined)).toBe(0)
      expect(orderItemQuantity({ detail: null })).toBe(0)
    })
  })

  describe("orderItemUnitPrice", () => {
    it("prefers the detail's charged unit_price", () => {
      expect(
        orderItemUnitPrice({ unit_price: 750, detail: { unit_price: 8.8 } })
      ).toBe(8.8)
    })

    it("falls back to the line-item unit_price when detail has none", () => {
      expect(orderItemUnitPrice({ unit_price: 15 })).toBe(15)
      expect(
        orderItemUnitPrice({ unit_price: 15, detail: { unit_price: null } })
      ).toBe(15)
    })

    it("returns 0 (never NaN) when nothing is present", () => {
      expect(orderItemUnitPrice({})).toBe(0)
      expect(orderItemUnitPrice(null)).toBe(0)
    })
  })

  it("line total (unit_price × quantity) is a real number, not NaN", () => {
    const item = { unit_price: 750, detail: { quantity: 2, unit_price: 12.5 } }
    const total = orderItemUnitPrice(item) * orderItemQuantity(item)
    expect(Number.isNaN(total)).toBe(false)
    expect(total).toBe(25)
  })
})
