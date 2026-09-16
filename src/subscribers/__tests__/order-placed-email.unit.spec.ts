/**
 * The order-confirmation email must show what the customer was charged.
 *
 * Why this test exists (prod, PG-2026-027, 2026-09-16): the email said
 * "Delivery: Free" and "Total Paid 801.36" for an order that was charged
 * GH₵30 delivery (+VAT) and paid 710.16. Two field-list gaps caused it, both
 * in the graph query — Medusa's totals decorator only sees what is SELECTED:
 *   • `shipping_methods.name` alone loads the relation without `amount`, so
 *     delivery priced at 0 in every confirmation email ever sent;
 *   • `items.is_tax_inclusive` unselected re-taxes tax-inclusive lines.
 * The maths are also pinned: every figure is ex-VAT, and they foot to total.
 */
import orderPlacedEmailHandler from "../order-placed-email"

const GOODS = [
  {
    id: "li_tape",
    title: "Packaging Tape",
    product_title: "Packaging Tape",
    variant_title: "24mm / Clear",
    unit_price: 9,
    thumbnail: null,
    metadata: {},
    detail: { quantity: 4, unit_price: 9 },
  },
  {
    id: "li_rsc",
    title: "RSC Cartons",
    product_title: "RSC Cartons",
    variant_title: "370×280×310 mm / Single Wall — Brown",
    unit_price: 12,
    thumbnail: "https://cdn.example/rsc.jpg",
    metadata: {},
    detail: { quantity: 50, unit_price: 12 },
  },
]
const FEE_LINE = {
  id: "li_fee",
  title: "Platform Fee",
  unit_price: 31.8,
  metadata: { pg_platform_fee: true },
  detail: { quantity: 1, unit_price: 31.8 },
}

/** PG-2026-027 as an EX-VAT order: goods 636 + fee 31.80 + delivery 30, 20%
 *  VAT on all of it = 139.56, total 837.36. */
const ORDER = {
  id: "order_27",
  display_id: 27,
  created_at: "2026-09-16T03:32:45.927Z",
  email: "rachtm+septee@gmail.com",
  currency_code: "ghs",
  item_subtotal: 667.8,
  shipping_subtotal: 30,
  tax_total: 139.56,
  discount_total: 0,
  total: 837.36,
  items: [...GOODS, FEE_LINE],
  shipping_methods: [{ name: "Yango Delivery", amount: 30, is_tax_inclusive: false }],
  shipping_address: { first_name: "Rachael", last_name: "Sep Tee" },
  customer: null,
}

function makeContainer(order: unknown) {
  const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() }
  const emailSvc = {
    isEnabled: () => true,
    sendOrderConfirmation: jest.fn().mockResolvedValue(undefined),
  }
  const query = { graph: jest.fn().mockResolvedValue({ data: order ? [order] : [] }) }
  const container = {
    resolve: (key: string) => {
      switch (key) {
        case "logger":
          return logger
        case "query":
          return query
        case "email":
          return emailSvc
        default:
          throw new Error(`unexpected resolve(${key})`)
      }
    },
  }
  return { container, emailSvc, query, logger }
}

function run(container: unknown) {
  return orderPlacedEmailHandler({
    event: { data: { id: "order_27" }, name: "order.placed" },
    container,
  } as never)
}

describe("order-placed-email", () => {
  it("selects the fields Medusa's totals decorator needs to price delivery and tax correctly", async () => {
    const { container, query } = makeContainer(ORDER)
    await run(container)

    const fields: string[] = query.graph.mock.calls[0][0].fields
    expect(fields).toEqual(
      expect.arrayContaining([
        "item_subtotal",
        "shipping_subtotal",
        "tax_total",
        "discount_total",
        "total",
        "items.is_tax_inclusive",
        "items.metadata",
        "shipping_methods.name",
        "shipping_methods.amount",
        "shipping_methods.is_tax_inclusive",
      ])
    )
    // `subtotal` is item_subtotal + shipping_subtotal in Medusa — never the
    // goods figure this email needs.
    expect(fields).not.toContain("subtotal")
  })

  it("emails ex-VAT figures that foot to the total, with delivery priced", async () => {
    const { container, emailSvc } = makeContainer(ORDER)
    await run(container)

    expect(emailSvc.sendOrderConfirmation).toHaveBeenCalledTimes(1)
    const sent = emailSvc.sendOrderConfirmation.mock.calls[0][0]

    expect(sent).toMatchObject({
      customer_email: "rachtm+septee@gmail.com",
      customer_name: "Rachael Sep Tee",
      delivery_method: "Yango Delivery",
      subtotal: 636, // goods only — the fee line is taken back out
      platform_fee: 31.8,
      shipping_total: 30, // NOT "Free"
      tax_total: 139.56,
      discount_total: 0,
      total: 837.36,
      currency_code: "ghs",
    })
    // The column foots: what the customer reads adds up to what they paid.
    const foot =
      sent.subtotal + sent.platform_fee - sent.discount_total + sent.shipping_total + sent.tax_total
    expect(Math.round(foot * 100) / 100).toBe(sent.total)

    // The fee is a charge row, never a product row.
    expect(sent.items.map((i: { title: string }) => i.title)).toEqual([
      "Packaging Tape",
      "RSC Cartons",
    ])
    expect(sent.items[1]).toMatchObject({ quantity: 50, unit_price: 12 })
  })

  it("does nothing when the order cannot be loaded", async () => {
    const { container, emailSvc, logger } = makeContainer(null)
    await run(container)
    expect(emailSvc.sendOrderConfirmation).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalled()
  })
})
