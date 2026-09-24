import type { MedusaRequest } from "@medusajs/framework/http"
import {
  EVAT_PENDING,
  type InvoiceBillTo,
  type InvoiceEvat,
  type InvoiceItemLine,
} from "../modules/email/templates/order-invoice"
import { type ChargeBreakdown, chargeBreakdownFromTotals } from "./charge-breakdown"
import { getConfiguredLevies } from "./levy-config"
import {
  ORDER_ITEM_DETAIL_FIELDS,
  orderItemQuantity,
  orderItemUnitPrice,
} from "./order-items"
import { formatOrderNumber } from "./order-number"
import { isPlatformFeeLine, orderPlatformFeeTotal } from "./platform-fee-config"
import { buildInvoiceUrl, buildTrackUrl } from "./order-tracking-token"
import { storefrontUrlFrom } from "./frontend-url"
import type { FulfillmentMethod } from "./pickup"
import { loadOrderFulfillmentMethod, type GraphQuery } from "./pickup-options"
import { loadOrderPromoCodes } from "./order-promo-codes"

/**
 * The customer's RECEIPT — assembled once, consumed everywhere.
 *
 * Three surfaces render this one document and they must not disagree, because
 * a customer can hold two of them at the same time:
 *   1. the storefront's on-screen receipt dialog (via `GET /store/order-lookup`),
 *   2. the emailed receipt (`POST /store/order-lookup/email`),
 *   3. the admin portal's Receipt view (`GET /admin/pg/orders/:id/receipt`)
 *      and its "Email to customer" button.
 *
 * (2) and (3) build from this module. (1) still shapes its own payload in the
 * storefront repo — separate repos can't share a module — but it consumes the
 * same `chargeBreakdown` ladder, and the rules that make the arithmetic right
 * are documented in one place now instead of three.
 *
 * ⚠ NAMING: the customer-facing copy says "Receipt" everywhere (2026-08-11),
 * but the URL param (`?invoice=1`), the link builders and the email-template
 * identifiers still say invoice. That is deliberate and load-bearing — every
 * receipt already sent, and every QR code already printed, encodes
 * `?invoice=1`. Renaming it would break links that are in customers' hands.
 */

/**
 * Every graph field the receipt needs. Any route building a receipt must
 * request exactly this list — a route that trims it silently produces a
 * DIFFERENT document from the emailed one.
 *
 * ⚠ `items.metadata` is not optional: it carries the platform-fee flag.
 * Without it the fee line is invoiced as a product AND counted in Subtotal,
 * i.e. charged twice on a tax document.
 */
export const RECEIPT_ORDER_FIELDS: string[] = [
  "id",
  "display_id",
  "created_at",
  "email",
  // storefront_url: links follow the storefront the order came from.
  "metadata",
  "currency_code",
  "item_total",
  "shipping_total",
  "tax_total",
  "discount_total",
  "total",
  // The BEFORE-tax figures the charge ladder is built from — the *_total
  // fields above include tax (see utils/charge-breakdown.ts).
  "item_subtotal",
  "shipping_subtotal",
  "discount_subtotal",
  "items.title",
  "items.product_title",
  "items.product_handle",
  "items.variant_title",
  "items.unit_price",
  // ⚠ Load-bearing for the totals, not for display. Medusa's totals decorator
  // reads `item.is_tax_inclusive ?? false` off the LOADED row — when the field
  // isn't selected, a tax-inclusive line is re-taxed and every total above
  // overstates what was charged (PG-2026-027: receipt 837.36 vs 710.16 paid).
  "items.is_tax_inclusive",
  "items.thumbnail",
  "items.metadata",
  ...ORDER_ITEM_DETAIL_FIELDS,
  "items.variant.options.value",
  "items.variant.options.option.title",
  "shipping_address.first_name",
  "shipping_address.last_name",
  "shipping_address.address_1",
  "shipping_address.address_2",
  "shipping_address.city",
  "shipping_address.province",
  "shipping_address.postal_code",
  "shipping_address.country_code",
  "shipping_address.phone",
]

/** The shape `RECEIPT_ORDER_FIELDS` returns — structurally what both the
 *  guest-lookup rows and a raw admin `query.graph` order satisfy. */
export type ReceiptOrderItem = {
  title?: string | null
  product_title?: string | null
  product_handle?: string | null
  variant_title?: string | null
  quantity?: number | null
  unit_price?: number | null
  thumbnail?: string | null
  metadata?: Record<string, unknown> | null
  detail?: { quantity?: number | null; unit_price?: number | null } | null
  variant?: {
    options?:
      | {
          value?: string | null
          option?: { title?: string | null } | null
        }[]
      | null
  } | null
}

export type ReceiptOrder = {
  id?: string
  display_id?: number
  created_at?: string | Date
  email?: string
  currency_code?: string
  item_total?: number
  shipping_total?: number
  tax_total?: number
  discount_total?: number
  total?: number
  item_subtotal?: number
  shipping_subtotal?: number
  discount_subtotal?: number
  items?: ReceiptOrderItem[] | null
  /** Carries `storefront_url` — the receipt's links go back to the
   *  storefront the order was placed on. */
  metadata?: Record<string, unknown> | null
  shipping_address?: {
    first_name?: string
    last_name?: string
    address_1?: string
    address_2?: string
    city?: string
    province?: string
    postal_code?: string
    country_code?: string
    phone?: string
  } | null
}

export type OrderReceipt = {
  /** Formatted customer-facing number, e.g. "PG-2026-019". */
  order_number: string
  receipt_date: string
  bill_to: InvoiceBillTo
  /** Every charged line EXCEPT the platform fee — see `receiptItems`. */
  items: InvoiceItemLine[]
  breakdown: ChargeBreakdown
  currency_code: string
  /** GRA e-invoicing fields — all "-" until GRA onboarding issues real data. */
  evat: InvoiceEvat
  /** Opaque tracking link (`?t=…`). */
  track_url: string
  /** Same link with `&invoice=1` — opens the receipt directly. This is what
   *  the QR encodes; the param name is frozen (see the file header). */
  receipt_url: string
  /** Customer self-pickup (2026-09-22): "pickup" relabels the fee row
   *  "Pickup" on every receipt surface (portal, storefront dialog, email). */
  fulfillment_method: FulfillmentMethod
}

const receiptDateFmt = new Intl.DateTimeFormat("en-GH", {
  day: "numeric",
  month: "long",
  year: "numeric",
})

/** Option values that mean "not applicable". Stored catalogue data may still
 *  carry the legacy em dash (U+2014), so both spellings are ignored. */
const PLACEHOLDER_OPTION_VALUES = new Set(["-", "—"])

/** "Standard • Kraft • No Printing" — the variant options, as shown on screen. */
export function receiptItemSpecs(item: ReceiptOrderItem): string | null {
  const options: Record<string, string> = {}
  for (const o of item.variant?.options ?? []) {
    if (o?.option?.title && o?.value) options[o.option.title] = o.value
  }
  const specs = [options["Size"], options["Material"], options["Printing"]]
    .filter((s): s is string => Boolean(s) && !PLACEHOLDER_OPTION_VALUES.has(s))
    .join(" • ")
  return specs || item.variant_title || null
}

/**
 * The invoiced lines.
 *
 * EVERY charged line is listed, service/fee lines included — otherwise the
 * amounts wouldn't sum to the Subtotal on a document a customer may file for
 * tax.
 *
 * ⚠ The PLATFORM FEE is the one exception, and for exactly the same reason: it
 * has its own row in the charges column and `chargeBreakdown` subtracts it
 * back out of Subtotal. Leaving it among the lines would show it twice and
 * stop the lines footing to Subtotal — the invariant this comment protects.
 */
export function receiptItems(
  items: ReceiptOrderItem[] | null | undefined
): InvoiceItemLine[] {
  return (items ?? [])
    .filter((i) => !isPlatformFeeLine(i))
    .map((i) => ({
      title: i.product_title || i.title || "Item",
      specs:
        i.product_handle === "print-setup"
          ? "One-time printing setup fee"
          : receiptItemSpecs(i),
      quantity: orderItemQuantity(i),
      unit_price: orderItemUnitPrice(i),
      thumbnail: i.thumbnail || null,
    }))
}

/** "Ama Mensah" from the shipping address, or the neutral fallback. */
export function receiptCustomerName(order: ReceiptOrder): string {
  const addr = order.shipping_address
  return (
    [addr?.first_name, addr?.last_name].filter(Boolean).join(" ") || "Customer"
  )
}

/**
 * Assemble the whole receipt for an order fetched with
 * `RECEIPT_ORDER_FIELDS`.
 *
 * The levy split is read from configuration (Settings → Platform), never
 * hard-coded, so the emailed and on-screen receipts for one order cannot
 * disagree. The platform fee is read off the order's own flagged line, never
 * recomputed from today's settings — see `orderPlatformFeeTotal`.
 */
export async function buildOrderReceipt(
  scope: MedusaRequest["scope"],
  order: ReceiptOrder
): Promise<OrderReceipt> {
  const addr = order.shipping_address
  const site = storefrontUrlFrom(order.metadata)
  const billToAddress =
    [addr?.address_1, addr?.address_2, addr?.city, addr?.province]
      .filter(Boolean)
      .join(", ") || null

  const query = scope.resolve("query")
  // ⚠ Looked up separately, NOT by adding shipping_methods.* to
  // RECEIPT_ORDER_FIELDS: selecting any shipping_methods field changes how
  // Medusa computes the loaded order's totals (see order-status-email.ts).
  const [levies, fulfillmentMethod, promoCodes] = await Promise.all([
    getConfiguredLevies(
      query as {
        graph: (cfg: Record<string, unknown>) => Promise<{ data: unknown[] }>
      }
    ),
    order.id
      ? loadOrderFulfillmentMethod(query as unknown as GraphQuery, order.id)
      : Promise.resolve<FulfillmentMethod>("delivery"),
    order.id
      ? loadOrderPromoCodes(query as unknown as GraphQuery, order.id)
      : Promise.resolve(null),
  ])

  const breakdown = chargeBreakdownFromTotals(
    order,
    {
      platformFee: orderPlatformFeeTotal(order.items),
      method: fulfillmentMethod,
      discountLabel: promoCodes,
    },
    levies
  )

  return {
    order_number: formatOrderNumber(
      order.display_id,
      order.created_at,
      order.id
    ),
    receipt_date: order.created_at
      ? receiptDateFmt.format(new Date(order.created_at))
      : "",
    bill_to: {
      name: receiptCustomerName(order),
      email: order.email ?? "",
      phone: addr?.phone || null,
      address: billToAddress,
    },
    items: receiptItems(order.items),
    breakdown,
    currency_code: order.currency_code || "ghs",
    evat: EVAT_PENDING,
    track_url: order.id ? buildTrackUrl(order.id, order.display_id, site) : "",
    receipt_url: order.id ? buildInvoiceUrl(order.id, order.display_id, site) : "",
    fulfillment_method: fulfillmentMethod,
  }
}
