/**
 * New-order alert to the admin team (user request 2026-09-29): every active
 * portal user gets one email per order, with the fee line kept out of the
 * items, and a failure never throws into the event bus.
 */
import orderPlacedAdminAlertHandler from "../order-placed-admin-alert"
import { adminEmailsFrom } from "../../utils/admin-recipients"
import { newOrderAlertEmail } from "../../modules/email/templates/new-order-alert"

const ORDER = {
  id: "order_37",
  display_id: 37,
  created_at: "2026-09-29T03:56:00.000Z",
  email: "ama@example.com",
  currency_code: "ghs",
  total: 837.36,
  metadata: {},
  items: [
    {
      id: "li_rsc",
      product_title: "RSC Cartons",
      variant_title: "Single Wall, Brown",
      unit_price: 12,
      metadata: {},
      detail: { quantity: 50, unit_price: 12 },
    },
    {
      id: "li_fee",
      title: "Platform Fee",
      unit_price: 31.8,
      metadata: { pg_platform_fee: true },
      detail: { quantity: 1, unit_price: 31.8 },
    },
  ],
  shipping_methods: [
    { name: "Yango Delivery", amount: 30, is_tax_inclusive: false, shipping_option_id: "so_yango" },
  ],
  shipping_address: {
    first_name: "Ama",
    last_name: "Mensah",
    phone: "+233241234567",
    address_1: "14 Independence Ave",
    city: "Accra",
  },
  customer: null,
}

const USERS = [
  { id: "u1", email: "boss@packaginggeneral.com", deleted_at: null },
  { id: "u2", email: "orders@packaginggeneral.com", deleted_at: null },
  { id: "u3", email: "gone@packaginggeneral.com", deleted_at: "2026-09-01T00:00:00Z" },
]

function makeContainer(opts: { order?: unknown; users?: unknown[]; enabled?: boolean } = {}) {
  const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() }
  const emailSvc = {
    isEnabled: () => opts.enabled ?? true,
    sendNewOrderAlert: jest.fn().mockResolvedValue({ sent: true }),
  }
  const query = {
    graph: jest.fn(async (cfg: { entity: string; fields?: string[] }) => {
      if (cfg.entity === "user") return { data: opts.users ?? USERS }
      if (cfg.entity === "order") return { data: opts.order === null ? [] : [opts.order ?? ORDER] }
      return { data: [] } // shipping options etc.
    }),
  }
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
  return orderPlacedAdminAlertHandler({
    event: { data: { id: "order_37" }, name: "order.placed" },
    container,
  } as never)
}

describe("order-placed-admin-alert", () => {
  it("emails every active admin with the order summary, fee line excluded", async () => {
    const { container, emailSvc } = makeContainer()
    await run(container)

    expect(emailSvc.sendNewOrderAlert).toHaveBeenCalledTimes(1)
    const sent = emailSvc.sendNewOrderAlert.mock.calls[0][0]
    expect(sent.to).toEqual(["boss@packaginggeneral.com", "orders@packaginggeneral.com"])
    expect(sent).toMatchObject({
      customer_name: "Ama Mensah",
      customer_email: "ama@example.com",
      customer_phone: "+233241234567",
      total: 837.36,
      fulfillment: "delivery",
      delivery_method: "Yango Delivery",
    })
    expect(sent.items).toEqual([
      expect.objectContaining({ title: "RSC Cartons", quantity: 50, unit_price: 12 }),
    ])
  })

  it("selects the fields the totals decorator needs to price `total`", async () => {
    const { container, query } = makeContainer()
    await run(container)
    const orderCall = query.graph.mock.calls.find((c) => c[0].entity === "order")!
    expect(orderCall[0].fields).toEqual(
      expect.arrayContaining([
        "total",
        "items.is_tax_inclusive",
        "items.metadata",
        "shipping_methods.amount",
        "shipping_methods.is_tax_inclusive",
      ])
    )
  })

  it("skips quietly when email is off or nobody is on the team", async () => {
    const off = makeContainer({ enabled: false })
    await run(off.container)
    expect(off.emailSvc.sendNewOrderAlert).not.toHaveBeenCalled()

    const empty = makeContainer({ users: [] })
    await run(empty.container)
    expect(empty.emailSvc.sendNewOrderAlert).not.toHaveBeenCalled()
    expect(empty.logger.warn).toHaveBeenCalled()
  })

  it("never throws into the event bus", async () => {
    const { container, query, logger } = makeContainer()
    query.graph.mockRejectedValueOnce(new Error("db down"))
    await expect(run(container)).resolves.toBeUndefined()
    expect(logger.error).toHaveBeenCalled()
  })
})

describe("adminEmailsFrom", () => {
  it("drops deleted and emailless users and de-duplicates case-insensitively", () => {
    expect(
      adminEmailsFrom([
        { email: "A@x.com" },
        { email: "a@x.com" },
        { email: null },
        { email: "  " },
        { email: "b@x.com", deleted_at: "2026-01-01" },
        { email: "c@x.com" },
      ])
    ).toEqual(["A@x.com", "c@x.com"])
  })
})

describe("newOrderAlertEmail", () => {
  const base = {
    order_number: "PG-2026-037",
    order_date: "2026-09-29T03:56:00.000Z",
    customer_name: "Ama <Mensah>",
    customer_email: "ama@example.com",
    customer_phone: "+233241234567",
    items: [{ title: "RSC Cartons", variant: "Single Wall, Brown", quantity: 50, unit_price: 12 }],
    total: 837.36,
    currency_code: "ghs",
    delivery_method: "Yango Delivery",
    shipping_address: { address_1: "14 Independence Ave", city: "Accra" },
  }

  afterEach(() => {
    delete process.env.ADMIN_URL
  })

  it("puts the order number and total in the subject, without em dashes", () => {
    const { subject, html, text } = newOrderAlertEmail(base)
    expect(subject).toMatch(/^New order PG-2026-037 \| GH₵\s?837\.36$/)
    expect(html + text + subject).not.toContain("—")
  })

  it("escapes customer-supplied text", () => {
    const { html } = newOrderAlertEmail(base)
    expect(html).toContain("Ama &lt;Mensah&gt;")
    expect(html).not.toContain("Ama <Mensah>")
  })

  it("links to the order in the admin portal, or degrades to text", () => {
    process.env.ADMIN_URL = "https://admin.packaginggeneral.com/"
    expect(newOrderAlertEmail(base).html).toContain(
      "https://admin.packaginggeneral.com/orders?q=PG-2026-037&amp;range=all"
    )
    delete process.env.ADMIN_URL
    const { html } = newOrderAlertEmail(base)
    expect(html).not.toContain("/orders?q=")
    expect(html).toContain("Open the Orders screen in the admin portal")
  })

  it("shows the delivery address for delivery but not for pickup", () => {
    expect(newOrderAlertEmail(base).text).toContain("Deliver to: 14 Independence Ave, Accra")
    const pickup = newOrderAlertEmail({ ...base, fulfillment: "pickup" })
    expect(pickup.text).not.toContain("Deliver to")
    expect(pickup.text).toContain("Pickup: Customer pickup")
  })
})
