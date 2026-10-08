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

describe("orderStatusEmail — delivery already paid (2026-10-08)", () => {
  const PAID = "No need to pay for delivery again - it was included in your order total."

  it("tells the customer not to pay the rider on the on-its-way email", () => {
    const { html, text } = orderStatusEmail({ ...BASE, status: "shipped" })
    expect(html).toContain(PAID)
    expect(text).toContain(PAID)
  })

  it("is only on the on-its-way email", () => {
    for (const status of ["processing", "delivered", "canceled"] as const) {
      const { html, text } = orderStatusEmail({ ...BASE, status })
      expect(html).not.toContain("pay for delivery")
      expect(text).not.toContain("pay for delivery")
    }
  })
})

describe("pickup orders (self-pickup, 2026-09-22)", () => {
  const pickup = {
    address: "12 Spintex Rd",
    city: "Accra",
    phone: "0244 000 000",
    maps_url: "https://maps.google.com/?q=5.63,-0.13",
    instructions: "Gate 2, ask for Kofi",
  }

  it("ready-for-pickup email carries the address, number, map and instructions", () => {
    const { subject, html, text } = orderStatusEmail({
      ...BASE,
      status: "pickup",
      fulfillment: "pickup",
      pickup,
    })
    expect(subject).toBe("Your order is ready for pickup!")
    expect(html).toContain("12 Spintex Rd, Accra")
    expect(html).toContain('href="tel:0244000000"')
    expect(html).toContain("https://maps.google.com/?q=5.63,-0.13")
    expect(html).toContain("Gate 2, ask for Kofi")
    expect(html).toContain("Get Directions")
    expect(text).toContain("Pickup address: 12 Spintex Rd, Accra")
    expect(text).toContain("Call us: 0244 000 000")
  })

  it("uses the four-step pickup tracker", () => {
    const { html } = orderStatusEmail({ ...BASE, status: "pickup", fulfillment: "pickup", pickup })
    expect(html).toContain("Ready for Pickup")
    expect(html).toContain("Collected")
    expect(html).not.toContain("Out for Delivery")
  })

  it("the final email says collected, not delivered", () => {
    const { subject, html } = orderStatusEmail({ ...BASE, status: "delivered", fulfillment: "pickup" })
    expect(subject).toBe("Your order has been collected")
    expect(html).toContain("Your order has been collected")
  })

  it("production email promises a pickup notice, not a delivery one", () => {
    const { html } = orderStatusEmail({ ...BASE, status: "processing", fulfillment: "pickup" })
    expect(html).toContain("ready for pickup")
    expect(html).not.toContain("ready for delivery")
  })

  it("delivery orders are unchanged", () => {
    const { subject, html } = orderStatusEmail({ ...BASE, status: "delivered" })
    expect(subject).toBe("Your order has been delivered")
    expect(html).toContain("Out for Delivery")
  })
})

describe("orderStatusEmail: courier details on the on-its-way email (2026-09-24)", () => {
  const courier = {
    name: "Kwame A.",
    vehicle: "Toyota Corolla, GR 1234-24",
    phone: "+233302000000",
    ext: "0163",
  }

  it("adds Courier, Vehicle and a tap-to-call Courier Phone row", () => {
    const { html, text } = orderStatusEmail({ ...BASE, status: "shipped", courier })
    expect(html).toContain("Courier")
    expect(html).toContain("Kwame A.")
    expect(html).toContain("Toyota Corolla, GR 1234-24")
    // The comma makes the dialler wait, then key in the extension.
    expect(html).toContain('href="tel:+233302000000,0163"')
    expect(html).toContain("+233302000000 ext 0163")
    expect(text).toContain("Courier: Kwame A.")
    expect(text).toContain("Vehicle: Toyota Corolla, GR 1234-24")
    expect(text).toContain("Courier phone: +233302000000 ext 0163")
  })

  it("renders exactly as before without a courier", () => {
    const withNull = orderStatusEmail({ ...BASE, status: "shipped", courier: null })
    const without = orderStatusEmail({ ...BASE, status: "shipped" })
    expect(withNull.html).toBe(without.html)
    expect(without.html).not.toContain("Courier Phone")
  })

  it("never shows the courier on any other status", () => {
    const { html, text } = orderStatusEmail({ ...BASE, status: "delivered", courier })
    expect(html).not.toContain("Kwame")
    expect(text).not.toContain("Kwame")
  })
})

describe("links follow the storefront the order was placed on (2026-09-24)", () => {
  const ORIGINAL = process.env.FRONTEND_URL
  beforeEach(() => {
    process.env.FRONTEND_URL =
      "https://www.packaginggeneral.com,https://app.packaginggeneral.com"
  })
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.FRONTEND_URL
    else process.env.FRONTEND_URL = ORIGINAL
  })

  it("uses site_url for the fallback links and the footer", () => {
    const { html, text } = orderStatusEmail({
      ...BASE,
      track_url: undefined as never,
      status: "delivered",
      site_url: "https://app.packaginggeneral.com",
    })
    expect(html).toContain('href="https://app.packaginggeneral.com/products"')
    expect(html).toContain("https://app.packaginggeneral.com/track-order")
    expect(text).toContain("https://app.packaginggeneral.com")
    expect(html).not.toContain("https://www.packaginggeneral.com/products")
  })

  it("falls back to the primary storefront without site_url", () => {
    const { html } = orderStatusEmail({ ...BASE, status: "delivered" })
    expect(html).toContain('href="https://www.packaginggeneral.com/products"')
  })
})

describe("orderStatusEmail: refunds (2026-09-28)", () => {
  it("refunded: own subject, Total Paid + Refund Amount, no tracker", () => {
    const out = orderStatusEmail({
      status: "refunded",
      order_number: "PG-2026-030",
      total: 500,
      refund_amount: 120,
      currency_code: "ghs",
    })
    expect(out.subject).toBe("Your refund has been issued")
    expect(out.html).toContain("Refund Amount")
    expect(out.html).toContain("Total Paid")
    expect(out.text).toContain("Refund Amount:")
    expect(out.text).toContain("PG-2026-030")
  })

  it("canceled with a refund: the plain-text part states the amount too", () => {
    const out = orderStatusEmail({
      status: "canceled",
      order_number: "PG-2026-031",
      total: 500,
      refund_amount: 500,
      currency_code: "ghs",
    })
    expect(out.html).toContain("Refund Amount")
    expect(out.text).toContain("Refund Amount:")
  })

  it("canceled without a refund has no refund line", () => {
    const out = orderStatusEmail({ status: "canceled", order_number: "PG-2026-032", total: 500 })
    expect(out.html).not.toContain("Refund Amount")
    expect(out.text).not.toContain("Refund Amount")
  })
})
