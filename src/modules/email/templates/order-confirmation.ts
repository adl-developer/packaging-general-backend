import {
  checklist,
  contactLine,
  ctaButtons,
  divider,
  eyebrow,
  formatMoney,
  heading,
  iconInfoCard,
  infoColumnsCard,
  itemsTable,
  paragraph,
  progressTracker,
  PICKUP_ORDER_STAGES,
  renderBrandedEmail,
  renderPlainText,
  statusBadge,
  siteUrl,
  toInvoiceUrl,
  chargeTotalsLines,
} from "./base"
import { type ChargeBreakdown, chargeBreakdown } from "../../../utils/charge-breakdown"

export type OrderItemLine = {
  title: string
  variant?: string | null
  quantity: number
  unit_price: number
  thumbnail?: string | null
}

export type OrderAddress = {
  first_name?: string | null
  last_name?: string | null
  address_1?: string | null
  address_2?: string | null
  city?: string | null
  province?: string | null
  postal_code?: string | null
  country_code?: string | null
}

/**
 * Sent immediately after a successful order.
 * Figma: Order Lifecycle → "Order Confirmed Email" (3427:407) — receipt
 * layout: ORDER NUMBER / ORDER DATE / DELIVERY strip, itemized product
 * table with Ghana levy breakdown, SHIPPING TO strip, checklist.
 */
export function orderConfirmationEmail(opts: {
  /** Storefront to link back to (the one the customer used); absent = primary. */
  site_url?: string | null
  customer_email: string
  customer_name: string
  /** Formatted customer-facing number, e.g. "PG-2026-019". */
  order_number: string
  order_date?: string | Date | null
  /** Shipping method name, e.g. "Standard · 5–7 days". */
  delivery_method?: string | null
  /** GOODS only. ⚠ The platform fee must NOT be in here — it is charged as a
   *  cart line item (Medusa has no order-level fee) but it is a charge, not
   *  something the customer chose, so it gets its own totals row below. */
  items: OrderItemLine[]
  /** Goods subtotal, with the platform fee already taken out. */
  subtotal: number
  /** The store's platform fee (0 or omitted when none was charged). */
  platform_fee?: number
  shipping_total?: number
  tax_total?: number
  discount_total?: number
  total: number
  /** The charge ladder (utils/charge-breakdown.ts). When absent — an older
   *  caller — it is derived from the fields above with the statutory split. */
  breakdown?: ChargeBreakdown | null
  currency_code: string
  shipping_address?: OrderAddress | null
  /** Opaque tracking link (see utils/order-tracking-token.ts) — carries no
   *  customer email or order number in the URL. */
  track_url?: string | null
  /** Customer self-pickup (2026-09-22). "pickup" relabels the address card
   *  "Pickup From", the fee row "Pickup" and uses the 4-step pickup tracker.
   *  Absent = delivery, unchanged. */
  fulfillment?: "delivery" | "pickup" | null
}) {
  const isPickup = opts.fulfillment === "pickup"
  const feeLabel = isPickup ? "Pickup" : "Delivery"
  const site = opts.site_url || siteUrl()
  // Deep-link so the track page runs the lookup immediately; the View Invoice
  // dialog lives there too. Falls back to the bare page (manual form) rather
  // than ever putting email/order params back in the URL.
  const trackUrl = opts.track_url || `${site}/track-order`
  const subject = "Your order has been confirmed!"

  const fmt = (n: number) => formatMoney(n, opts.currency_code)

  const orderDate = opts.order_date ? new Date(opts.order_date) : new Date()
  const orderDateLabel = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(orderDate)

  const infoCard = infoColumnsCard([
    { label: "Order Number", value: opts.order_number },
    { label: "Order Date", value: orderDateLabel },
    { label: feeLabel, value: opts.delivery_method || "-" },
  ])

  // The shared charge ladder (client, 2026-09-23): Subtotal → Discount →
  // Delivery → Platform Fee → VAT → NHIL → GETFund, each levy on its own line
  // — the same rows as the receipt, the tracking page and the admin.
  const breakdown =
    opts.breakdown ??
    chargeBreakdown({
      itemSubtotal: opts.subtotal + (opts.platform_fee ?? 0),
      platformFee: opts.platform_fee ?? 0,
      shippingSubtotal: opts.shipping_total ?? 0,
      discountSubtotal: opts.discount_total ?? 0,
      total: opts.total,
      method: isPickup ? "pickup" : "delivery",
    })
  const { lines: totalsLines, total: totalLine } = chargeTotalsLines(
    breakdown.rows,
    fmt,
    "Total Paid"
  )

  // Receipt-style itemized table: one row per product (thumbnail + title +
  // variant subline · QTY · UNIT · AMOUNT) followed by the totals breakdown.
  const productsTable = itemsTable({
    rows: opts.items.map((i) => ({
      title: i.title,
      subtitle: i.variant,
      quantity: i.quantity,
      unit_price: i.unit_price,
      thumbnail: i.thumbnail,
    })),
    fmt,
    totals: { lines: totalsLines, total: totalLine },
  })

  // "Amara Mensah · 14 Independence Ave, Accra, Ghana"
  const addr = opts.shipping_address
  let shippingCard = ""
  if (addr) {
    const name = [addr.first_name, addr.last_name].filter(Boolean).join(" ")
    let country = ""
    if (addr.country_code) {
      try {
        country =
          new Intl.DisplayNames(["en"], { type: "region" }).of(
            addr.country_code.toUpperCase()
          ) || addr.country_code.toUpperCase()
      } catch {
        country = addr.country_code.toUpperCase()
      }
    }
    const place = [addr.address_1, addr.address_2, addr.city, country]
      .filter(Boolean)
      .join(", ")
    const line = [name, place].filter(Boolean).join(" · ")
    if (line) {
      shippingCard = iconInfoCard(
        "📍",
        isPickup ? "Pickup From" : "Shipping To",
        line
      )
    }
  }

  const bodyHtml = `
    ${progressTracker(1, isPickup ? PICKUP_ORDER_STAGES : undefined)}
    ${eyebrow(opts.customer_name ? `Hello, ${opts.customer_name}` : "Hello")}
    ${heading("Your order has been confirmed!")}
    ${statusBadge("Confirmed")}
    ${divider(20)}
    ${paragraph(
      `Great news! We&#39;ve received your order and our team is already getting things ready. Production begins within <strong>24 hours</strong>. We&#39;ll keep you updated at every step.`
    )}
    ${infoCard}
    ${productsTable}
    ${shippingCard}
    ${checklist("What happens next", [
      "Our team reviews your specifications",
      "Production begins within 24 hours",
      "We'll notify you when your order is ready",
    ])}
    ${ctaButtons(
      { label: "Track My Order", url: trackUrl },
      { label: "View Receipt", url: toInvoiceUrl(trackUrl) }
    )}
    ${contactLine()}`

  const bodyText =
    (opts.customer_name ? `Hello, ${opts.customer_name}.\n\n` : "") +
    "Great news! We've received your order and our team is already getting " +
    "things ready. Production begins within 24 hours. We'll keep you updated " +
    "at every step.\n\n" +
    `Order Number: ${opts.order_number}\n` +
    `Order Date: ${orderDateLabel}\n` +
    (opts.delivery_method ? `${feeLabel}: ${opts.delivery_method}\n` : "") +
    opts.items
      .map(
        (i) =>
          `  • ${i.title}${i.variant ? ` (${i.variant})` : ""}, Qty ${i.quantity}: ${fmt(i.unit_price * i.quantity)}`
      )
      .join("\n") +
    totalsLines.map((l) => `\n${l.label}: ${l.value}`).join("") +
    (totalLine ? `\n${totalLine.label}: ${totalLine.value}` : "")

  return {
    subject,
    html: renderBrandedEmail({
      siteUrl: site,
      preheader: `Order ${opts.order_number} confirmed · ${fmt(opts.total)}`,
      title: subject,
      bodyHtml,
    }),
    text: renderPlainText({
      siteUrl: site,
      title: subject,
      body: bodyText,
      ctaLabel: "Track My Order",
      ctaUrl: trackUrl,
    }),
  }
}
