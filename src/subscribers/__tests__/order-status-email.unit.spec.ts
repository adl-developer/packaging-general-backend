/**
 * Status emails (processing / shipped / delivered / canceled) carry the
 * delivery method the customer chose and a `total` equal to the charge.
 *
 * Same two graph-field traps as the confirmation email (2026-09-16): a partial
 * `shipping_methods` select must carry `amount` or `total` silently drops the
 * delivery; `items.is_tax_inclusive` must be selected or tax-inclusive lines
 * are re-taxed.
 */
const resolveOrderId = jest.fn()
const resolveStatusEvent = jest.fn()
jest.mock("../../utils/order-status-events", () => ({
  // Pure — the real one, so the refund figure is exercised, not stubbed.
  notifiedRefundAmount: jest.requireActual("../../utils/order-status-events")
    .notifiedRefundAmount,
  resolveOrderId: (...args: unknown[]) => resolveOrderId(...args),
  resolveStatusEvent: (...args: unknown[]) => resolveStatusEvent(...args),
}))

import { PLATFORM_FEE_ITEM_FLAG } from "../../api/admin/pg/settings/platform-fee"
import orderStatusEmailHandler from "../order-status-email"

const ORDER = {
  id: "order_27",
  display_id: 27,
  created_at: "2026-09-16T03:32:45.927Z",
  email: "rachtm+septee@gmail.com",
  metadata: {},
  total: 837.36,
  currency_code: "ghs",
  shipping_address: { first_name: "Rachael" },
  customer: null,
  items: [
    {
      title: "RSC Cartons",
      product_handle: "rsc-carton",
      variant_title: "370×280×310 mm",
      thumbnail: null,
      detail: { quantity: 50 },
    },
  ],
  shipping_methods: [{ name: "Yango Delivery", amount: 30, is_tax_inclusive: false }],
  payment_collections: [],
}

function makeContainer(order: unknown, orderOps?: unknown) {
  const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() }
  const emailSvc = {
    isEnabled: () => true,
    sendOrderStatusUpdate: jest.fn().mockResolvedValue(undefined),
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
        case "order_ops":
          if (orderOps) return orderOps
          throw new Error("unexpected resolve(order_ops)")
        default:
          throw new Error(`unexpected resolve(${key})`)
      }
    },
  }
  return { container, emailSvc, query, logger }
}

function run(container: unknown) {
  return orderStatusEmailHandler({
    event: { data: { id: "ship_1" }, name: "shipment.created" },
    container,
  } as never)
}

beforeEach(() => {
  jest.clearAllMocks()
  resolveStatusEvent.mockReturnValue({
    status: "shipped",
    lookup: { kind: "fulfillment", id: "ful_1" },
  })
  resolveOrderId.mockResolvedValue("order_27")
})

describe("order-status-email", () => {
  it("selects the delivery method WITH its amount and the tax flag", async () => {
    const { container, query } = makeContainer(ORDER)
    await run(container)

    const fields: string[] = query.graph.mock.calls[0][0].fields
    expect(fields).toEqual(
      expect.arrayContaining([
        "total",
        "items.is_tax_inclusive",
        "shipping_methods.name",
        "shipping_methods.amount",
        "shipping_methods.is_tax_inclusive",
      ])
    )
  })

  it("passes the chosen delivery method and the charged total to the template", async () => {
    const { container, emailSvc } = makeContainer(ORDER)
    await run(container)

    expect(emailSvc.sendOrderStatusUpdate).toHaveBeenCalledTimes(1)
    expect(emailSvc.sendOrderStatusUpdate.mock.calls[0][0]).toMatchObject({
      to: "rachtm+septee@gmail.com",
      status: "shipped",
      order_number: expect.stringContaining("27"),
      delivery_option: "Yango Delivery",
      total: 837.36,
      currency_code: "ghs",
      quantity_label: "50 units",
    })
  })

  // Seen on PG-2026-027's "out for delivery" email (2026-09-17): the fee is a
  // cart LINE ITEM, and the item table listed "Platform Fee · 1" under the
  // cartons as if it were something being delivered.
  it("selects item metadata and leaves the platform-fee line out of the product list", async () => {
    const { container, emailSvc, query } = makeContainer({
      ...ORDER,
      items: [
        ...ORDER.items,
        {
          title: "Platform Fee",
          product_handle: null,
          variant_title: null,
          thumbnail: null,
          detail: { quantity: 1 },
          metadata: { [PLATFORM_FEE_ITEM_FLAG]: true },
        },
      ],
    })
    await run(container)

    expect(query.graph.mock.calls[0][0].fields).toContain("items.metadata")
    const sent = emailSvc.sendOrderStatusUpdate.mock.calls[0][0]
    expect(sent.products.map((p: { name: string }) => p.name)).toEqual(["RSC Cartons"])
    expect(sent.quantity_label).toBe("50 units")
  })

  it("passes a storefront reorder deep link keyed on the order id", async () => {
    const { container, emailSvc } = makeContainer(ORDER)
    await run(container)

    const sent = emailSvc.sendOrderStatusUpdate.mock.calls[0][0]
    expect(sent.reorder_url).toMatch(/^https?:\/\/.+\/account\/orders\/reorder\/order_27$/)
  })

  it("sends no delivery option when the order has no shipping method", async () => {
    const { container, emailSvc } = makeContainer({ ...ORDER, shipping_methods: [] })
    await run(container)
    expect(emailSvc.sendOrderStatusUpdate.mock.calls[0][0].delivery_option).toBeNull()
  })

  it("honours the customer's email opt-out", async () => {
    const { container, emailSvc } = makeContainer({
      ...ORDER,
      metadata: { notify_email: false },
    })
    await run(container)
    expect(emailSvc.sendOrderStatusUpdate).not.toHaveBeenCalled()
  })
})

describe("order-status-email: courier details (2026-09-24)", () => {
  const PROGRESS = {
    courier_name: "Kwame A.",
    car_model: "Toyota Corolla",
    car_number: "GR 1234-24",
    transport_type: "car",
    courier_phone: "+233302000000",
    courier_phone_ext: "0163",
  }
  const ops = (yango_status: string) => ({
    listOrderAssignments: jest.fn().mockResolvedValue([
      { yango_claim_id: "claim_1", yango_status, yango_progress: PROGRESS },
    ]),
  })

  it("names the courier once Yango reports the pickup", async () => {
    const { container, emailSvc } = makeContainer(ORDER, ops("pickuped"))
    await run(container)
    expect(emailSvc.sendOrderStatusUpdate.mock.calls[0][0].courier).toEqual({
      name: "Kwame A.",
      vehicle: "Toyota Corolla, GR 1234-24",
      phone: "+233302000000",
      ext: "0163",
    })
  })

  it("sends none when staff marked it in transit before the courier had it", async () => {
    const { container, emailSvc } = makeContainer(ORDER, ops("performer_found"))
    await run(container)
    expect(emailSvc.sendOrderStatusUpdate.mock.calls[0][0].courier).toBeNull()
  })

  it("still sends the email when the booking can't be read", async () => {
    const { container, emailSvc } = makeContainer(ORDER, {
      listOrderAssignments: jest.fn().mockRejectedValue(new Error("db down")),
    })
    await run(container)
    expect(emailSvc.sendOrderStatusUpdate).toHaveBeenCalledTimes(1)
    expect(emailSvc.sendOrderStatusUpdate.mock.calls[0][0].courier).toBeNull()
  })
})
