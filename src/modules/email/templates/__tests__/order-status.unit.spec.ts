/**
 * The delivered email's "Reorder" button must deep-link into the storefront's
 * real one-click reorder (which needs the order id), not the products page.
 * Without a reorder URL (older callers) it falls back to /products.
 */
import { orderStatusEmail } from "../order-status"

const BASE = {
  order_number: "PG-2026-027",
  customer_name: "Rachael",
  track_url: "https://app.example.com/t/abc",
  product_name: "RSC Cartons",
  total: 837.36,
  currency_code: "ghs",
}

describe("orderStatusEmail — delivered", () => {
  it("links the Reorder button to the storefront reorder URL when given", () => {
    const { html, text } = orderStatusEmail({
      ...BASE,
      status: "delivered",
      reorder_url: "https://app.example.com/account/orders/reorder/order_27",
    })
    expect(html).toContain('href="https://app.example.com/account/orders/reorder/order_27"')
    expect(text).toContain("https://app.example.com/account/orders/reorder/order_27")
    expect(html).not.toMatch(/href="[^"]*\/products"/)
  })

  it("falls back to the products page when no reorder URL is provided", () => {
    const { html } = orderStatusEmail({ ...BASE, status: "delivered" })
    expect(html).toMatch(/href="[^"]*\/products"/)
  })

  it("leaves other statuses untouched by the reorder URL", () => {
    const { html } = orderStatusEmail({
      ...BASE,
      status: "shipped",
      reorder_url: "https://app.example.com/account/orders/reorder/order_27",
    })
    expect(html).not.toContain("/account/orders/reorder/")
  })
})
