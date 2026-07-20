import {
  badgeValue,
  checklist,
  contactLine,
  ctaButtons,
  detailsCard,
  divider,
  escapeHtml,
  eyebrow,
  heading,
  paragraph,
  progressTracker,
  renderBrandedEmail,
  renderPlainText,
  statusBadge,
  siteUrl,
  DetailRow,
} from "./base"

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
 * Figma: Order Lifecycle → "Order Confirmed Email" (3385:2596).
 */
export function orderConfirmationEmail(opts: {
  customer_email: string
  customer_name: string
  /** Formatted customer-facing number, e.g. "PG-2026-019". */
  order_number: string
  items: OrderItemLine[]
  subtotal: number
  shipping_total?: number
  tax_total?: number
  discount_total?: number
  total: number
  currency_code: string
  shipping_address?: OrderAddress | null
}) {
  const site = siteUrl()
  // Deep-link so the track page runs the lookup immediately (order number +
  // email are the lookup credentials); the View Invoice dialog lives there too.
  const trackUrl = `${site}/track-order?order=${encodeURIComponent(
    opts.order_number
  )}&email=${encodeURIComponent(opts.customer_email)}`
  const subject = "Your order has been confirmed!"

  const fmt = (n: number) =>
    new Intl.NumberFormat("en-GH", {
      style: "currency",
      currency: (opts.currency_code || "ghs").toUpperCase(),
    }).format(n)

  const firstItem = opts.items[0]
  const totalUnits = opts.items.reduce((sum, i) => sum + (i.quantity || 0), 0)

  const rows: DetailRow[] = [
    { label: "Order Number", valueHtml: escapeHtml(opts.order_number) },
  ]
  if (opts.items.length === 1 && firstItem) {
    // Single product — exact Figma shape: Product + Quantity rows.
    rows.push({ label: "Product", valueHtml: escapeHtml(firstItem.title) })
    rows.push({ label: "Quantity", valueHtml: `${totalUnits} units` })
  } else {
    // Multiple products — one row each, quantity as a muted subline.
    opts.items.forEach((item, idx) => {
      rows.push({
        label: `Product ${idx + 1}`,
        valueHtml:
          escapeHtml(item.title) +
          `<br><span style="font-size:12px;line-height:18px;color:#7a7575;">${item.quantity} units</span>`,
      })
    })
  }
  rows.push({ label: "Status", valueHtml: badgeValue("Confirmed") })
  rows.push({ label: "Total Amount", valueHtml: escapeHtml(fmt(opts.total)), big: true })

  const bodyHtml = `
    ${progressTracker(1)}
    ${eyebrow(opts.customer_name ? `Hello, ${opts.customer_name}` : "Hello")}
    ${heading("Your order has been confirmed!")}
    ${statusBadge("Confirmed")}
    ${divider(20)}
    ${paragraph(
      `Great news — we&#39;ve received your order and our team is preparing it for production. We&#39;ll review your specifications and notify you if we need any clarification. Estimated production begins within <strong>24 hours</strong>.`
    )}
    ${detailsCard("Order Details", rows)}
    ${checklist("What happens next", [
      "Our team reviews your specifications",
      "Production begins within 24 hours",
      "We'll notify you when your order is ready",
    ])}
    ${paragraph(
      "Our team will review your specifications within 24 hours and reach out if we need anything.",
      { marginTop: 32 }
    )}
    ${ctaButtons(
      { label: "Track My Order", url: trackUrl },
      { label: "View Invoice", url: trackUrl }
    )}
    ${contactLine()}`

  const bodyText =
    (opts.customer_name ? `Hello, ${opts.customer_name}.\n\n` : "") +
    "Great news — we've received your order and our team is preparing it for " +
    "production. We'll review your specifications and notify you if we need " +
    "any clarification. Estimated production begins within 24 hours.\n\n" +
    `Order Number: ${opts.order_number}\n` +
    opts.items
      .map(
        (i) =>
          `  • ${i.title}${i.variant ? ` (${i.variant})` : ""} — Qty ${i.quantity} — ${fmt(i.unit_price * i.quantity)}`
      )
      .join("\n") +
    `\nTotal: ${fmt(opts.total)}`

  return {
    subject,
    html: renderBrandedEmail({
      preheader: `Order ${opts.order_number} confirmed · ${fmt(opts.total)}`,
      title: subject,
      bodyHtml,
    }),
    text: renderPlainText({
      title: subject,
      body: bodyText,
      ctaLabel: "Track My Order",
      ctaUrl: trackUrl,
    }),
  }
}
