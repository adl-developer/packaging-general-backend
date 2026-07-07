/**
 * Reading order-line quantity/price from a RAW `query.graph({ entity: "order" })`
 * result.
 *
 * ⚠ Medusa v2 gotcha: `Order.items` is a `hasMany(OrderItem)`. The per-order
 * `quantity` (and the version-specific `unit_price` override) live on the
 * OrderItem — exposed in the query graph under `items.detail` — while the
 * descriptive columns (`title`, `variant_title`, `unit_price`, `thumbnail`)
 * come from the linked OrderLineItem, exposed directly on `items`.
 *
 * Medusa's own store/admin order endpoints fetch `*items.detail` and run
 * `transformOrder` to flatten `detail.quantity` / `detail.unit_price` up onto
 * each item. Custom routes that call `query.graph` directly DON'T get that
 * transform, so `items.quantity` comes back `undefined` (→ "Qty undefined",
 * NaN line totals). Always request `items.detail.quantity` +
 * `items.detail.unit_price` and read them through these helpers.
 *
 * Mirrors @medusajs/order transform-order.js:
 *   quantity:   detail.quantity
 *   unit_price: detail.unit_price ?? item.unit_price
 */

/** Graph field paths every order-item query needs so quantity/price resolve. */
export const ORDER_ITEM_DETAIL_FIELDS = [
  "items.detail.quantity",
  "items.detail.unit_price",
] as const

type RawOrderItem = {
  quantity?: number | null
  unit_price?: number | null
  detail?: { quantity?: number | null; unit_price?: number | null } | null
} | null | undefined

/** Ordered quantity for a raw graph order item (0 when absent). */
export function orderItemQuantity(item: RawOrderItem): number {
  return Number(item?.detail?.quantity ?? item?.quantity ?? 0)
}

/** Charged unit price for a raw graph order item — prefers the OrderItem
 *  detail's version-specific price, falling back to the line-item price. */
export function orderItemUnitPrice(item: RawOrderItem): number {
  return Number(item?.detail?.unit_price ?? item?.unit_price ?? 0)
}
