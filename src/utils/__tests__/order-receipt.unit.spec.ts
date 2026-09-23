import { PLATFORM_FEE_ITEM_FLAG } from "../../api/admin/pg/settings/platform-fee"
import { invoiceQrPng, RECEIPT_QR_ENABLED } from "../invoice-qr"
import {
  buildOrderReceipt,
  receiptCustomerName,
  receiptItems,
  receiptItemSpecs,
  RECEIPT_ORDER_FIELDS,
  type ReceiptOrder,
} from "../order-receipt"

/**
 * The receipt builder is the one place three surfaces agree on what a customer
 * was charged: the storefront dialog, the emailed document, and the admin
 * portal's Receipt view. Every test here guards an arithmetic or field-list
 * mistake that would let two of those disagree while both look plausible.
 */

process.env.ORDER_TRACKING_SECRET ??= "test-secret"
process.env.FRONTEND_URL ??= "https://shop.example.com"

/** A scope whose `query.graph` answers the levy lookup and nothing else. */
function scopeWithLevies(
  levies: { vat: number; nhil: number; getfund: number } | null
) {
  return {
    resolve: () => ({
      graph: async () => ({
        data: levies
          ? [{ id: "txreg_1", tax_rates: [{ is_default: true, metadata: { levies } }] }]
          : [],
      }),
    }),
  } as unknown as Parameters<typeof buildOrderReceipt>[0]
}

const goodsLine = {
  product_title: "RSC Box",
  unit_price: 100,
  detail: { quantity: 10, unit_price: 100 },
  variant: {
    options: [
      { value: "Standard", option: { title: "Size" } },
      { value: "Kraft", option: { title: "Material" } },
      { value: "No Printing", option: { title: "Printing" } },
    ],
  },
}

const feeLine = {
  title: "Platform fee",
  unit_price: 25,
  detail: { quantity: 1, unit_price: 25 },
  metadata: { [PLATFORM_FEE_ITEM_FLAG]: true },
}

/** GH₵1,000 goods + GH₵25 fee + GH₵30 delivery, taxed at 20%. */
const order: ReceiptOrder = {
  id: "order_01HTEST",
  display_id: 19,
  created_at: "2026-07-27T10:00:00.000Z",
  email: "ama@example.com",
  currency_code: "ghs",
  // Realistic Medusa totals (20% on goods + fee + delivery): the *_total
  // fields INCLUDE tax, the *_subtotal ones don't. The old fixture put
  // before-tax numbers in the *_total fields, which is how the receipt's
  // tax-counted-twice bug went unnoticed.
  item_total: 1230,
  shipping_total: 36,
  tax_total: 211,
  discount_total: 0,
  total: 1266,
  item_subtotal: 1025,
  shipping_subtotal: 30,
  discount_subtotal: 0,
  items: [goodsLine, feeLine],
  shipping_address: {
    first_name: "Ama",
    last_name: "Mensah",
    address_1: "12 Oxford St",
    city: "Accra",
    phone: "+233201234567",
  },
}

describe("RECEIPT_ORDER_FIELDS", () => {
  // Dropping this one field is the silent double-charge: without it the fee
  // line can't be identified, so it is invoiced as a product AND left inside
  // Subtotal.
  it("requests items.metadata, which carries the platform-fee flag", () => {
    expect(RECEIPT_ORDER_FIELDS).toContain("items.metadata")
  })

  // Medusa v2 keeps per-order quantity/price on items.detail — omitting these
  // produced "Qty undefined" and GH₵NaN once already.
  it("requests the OrderItem detail quantity and price", () => {
    expect(RECEIPT_ORDER_FIELDS).toContain("items.detail.quantity")
    expect(RECEIPT_ORDER_FIELDS).toContain("items.detail.unit_price")
  })

  // Medusa's totals decorator reads `item.is_tax_inclusive ?? false` off the
  // LOADED row. Unselected, a tax-inclusive line is re-taxed and every total
  // overstates the charge (PG-2026-027: 837.36 on the receipt, 710.16 paid).
  it("requests items.is_tax_inclusive so the totals equal the charge", () => {
    expect(RECEIPT_ORDER_FIELDS).toContain("items.is_tax_inclusive")
  })

  it("requests every total the breakdown foots from", () => {
    for (const f of [
      "item_subtotal",
      "shipping_subtotal",
      "discount_subtotal",
      "total",
    ]) {
      expect(RECEIPT_ORDER_FIELDS).toContain(f)
    }
  })
})

describe("receiptItems", () => {
  it("drops the platform-fee line — it has its own row in the charges column", () => {
    const lines = receiptItems([goodsLine, feeLine])
    expect(lines).toHaveLength(1)
    expect(lines[0].title).toBe("RSC Box")
  })

  it("reads quantity and price off the OrderItem detail", () => {
    const [line] = receiptItems([goodsLine])
    expect(line.quantity).toBe(10)
    expect(line.unit_price).toBe(100)
  })

  it("labels the printing setup line rather than showing its variant specs", () => {
    const [line] = receiptItems([
      { product_handle: "print-setup", title: "Print setup", detail: { quantity: 1, unit_price: 50 } },
    ])
    expect(line.specs).toBe("One-time printing setup fee")
  })

  it("survives an order whose items are missing entirely", () => {
    expect(receiptItems(null)).toEqual([])
    expect(receiptItems(undefined)).toEqual([])
  })
})

describe("receiptItemSpecs", () => {
  it("joins Size • Material • Printing", () => {
    expect(receiptItemSpecs(goodsLine)).toBe("Standard • Kraft • No Printing")
  })

  it("falls back to the flat variant title when the variant is gone", () => {
    expect(
      receiptItemSpecs({ variant_title: '10" / Brown Kraft', variant: null })
    ).toBe('10" / Brown Kraft')
  })

  it("ignores placeholder dashes", () => {
    expect(
      receiptItemSpecs({
        variant: { options: [{ value: "—", option: { title: "Size" } }] },
      })
    ).toBeNull()
  })
})

describe("receiptCustomerName", () => {
  it("uses the shipping address name", () => {
    expect(receiptCustomerName(order)).toBe("Ama Mensah")
  })

  it("falls back to a neutral label with no address", () => {
    expect(receiptCustomerName({ shipping_address: null })).toBe("Customer")
  })
})

describe("buildOrderReceipt", () => {
  it("subtracts the platform fee from Subtotal and gives it its own row", async () => {
    const r = await buildOrderReceipt(scopeWithLevies(null), order)
    expect(r.breakdown.platformFee).toBe(25)
    // Goods only — 1025 item_total less the 25 fee.
    expect(r.breakdown.subtotal).toBe(1000)
    // The invariant: listed lines sum to Subtotal.
    const lineSum = r.items.reduce((s, i) => s + i.unit_price * i.quantity, 0)
    expect(lineSum).toBe(r.breakdown.subtotal)
  })

  it("splits the levies so they sum to the tax actually charged", async () => {
    const r = await buildOrderReceipt(scopeWithLevies(null), order)
    const { vat, nhil, getfund, taxTotal } = r.breakdown
    expect(Math.round((vat + nhil + getfund) * 100) / 100).toBe(taxTotal)
    expect(taxTotal).toBe(211)
  })

  it("itemises by the CONFIGURED split, not the statutory default", async () => {
    const r = await buildOrderReceipt(
      scopeWithLevies({ vat: 16, nhil: 2, getfund: 2 }),
      order
    )
    // 211 × 16/20 = 168.80 — the statutory 15/20 split would give 158.25.
    expect(r.breakdown.vat).toBe(168.8)
    expect(
      Math.round((r.breakdown.vat + r.breakdown.nhil + r.breakdown.getfund) * 100) / 100
    ).toBe(211)
  })

  it("foots: totalBeforeTax + tax === total", async () => {
    const r = await buildOrderReceipt(scopeWithLevies(null), order)
    expect(
      Math.round((r.breakdown.totalBeforeTax + r.breakdown.taxTotal) * 100) / 100
    ).toBe(r.breakdown.total)
  })

  it("formats the order number and date the customer sees", async () => {
    const r = await buildOrderReceipt(scopeWithLevies(null), order)
    expect(r.order_number).toBe("PG-2026-019")
    expect(r.receipt_date).toContain("2026")
  })

  it("mints a signed receipt link carrying the frozen invoice=1 param", async () => {
    const r = await buildOrderReceipt(scopeWithLevies(null), order)
    // The param name is what every already-sent email and printed QR encodes.
    // Since 2026-09-17 the link is the SHORT form (`/t/<display_id>.<sig>`),
    // so the flag is the first query param.
    expect(r.receipt_url).toMatch(/\/t\/19\.[A-Za-z0-9_-]{10}\?invoice=1$/)
    expect(r.track_url).toMatch(/\/t\/19\.[A-Za-z0-9_-]{10}$/)
    // No PII in the link — that was the point of the opaque token.
    expect(r.receipt_url).not.toContain("ama@example.com")
    expect(r.receipt_url).not.toContain("PG-2026-019")
  })

  it("renders for an order with no address and no items", async () => {
    const r = await buildOrderReceipt(scopeWithLevies(null), {
      id: "order_bare",
      display_id: 4,
      created_at: "2026-07-27T10:00:00.000Z",
      email: "guest@example.com",
      total: 0,
    })
    expect(r.bill_to.name).toBe("Customer")
    expect(r.bill_to.address).toBeNull()
    expect(r.items).toEqual([])
    expect(r.breakdown.total).toBe(0)
  })

  it("leaves every E-VAT field pending until GRA onboarding", async () => {
    const r = await buildOrderReceipt(scopeWithLevies(null), order)
    expect(Object.values(r.evat).every((v) => v === "—")).toBe(true)
  })
})

describe("the receipt QR switch", () => {
  // Written against the flag rather than pinned to `false`, so flipping
  // RECEIPT_QR_ENABLED back on doesn't require editing a test to say the
  // opposite of what it says now.
  it("emits nothing while the switch is off, and a PNG when it is on", async () => {
    const png = await invoiceQrPng("https://shop.example.com/track-order?t=abc")
    if (RECEIPT_QR_ENABLED) {
      expect(png).toBeInstanceOf(Buffer)
    } else {
      expect(png).toBeNull()
    }
  })

  // The one thing that must hold either way: no consumer may assume a QR
  // exists. Both email routes attach it only when non-null and the templates
  // degrade to a plain link.
  it("keeps the receipt payload independent of the QR", async () => {
    const r = await buildOrderReceipt(scopeWithLevies(null), order)
    expect(r.receipt_url).toContain("/t/19.")
    expect(r).not.toHaveProperty("qr")
  })
})
