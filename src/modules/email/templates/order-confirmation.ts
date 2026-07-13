import { renderBrandedEmail, renderPlainText, escapeHtml, BRAND_COLORS } from "./base"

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
  const siteUrl = process.env.FRONTEND_URL || "https://www.packaginggeneral.com"
  // Deep-link so the track page runs the lookup immediately — same shape the
  // order-status emails use (order number + email are the lookup credentials).
  const trackUrl = `${siteUrl}/track-order?order=${encodeURIComponent(
    opts.order_number
  )}&email=${encodeURIComponent(opts.customer_email)}`
  const supportEmail =
    process.env.EMAIL_REPLY_TO || process.env.EMAIL_ADMIN_RECIPIENT || "info@packaginggeneral.com"
  const subject = `Order ${opts.order_number} confirmed — Packaging General`

  // Ghana-friendly currency grouping (GH₵). Falls back gracefully for any code.
  const fmt = (n: number) =>
    new Intl.NumberFormat("en-GH", {
      style: "currency",
      currency: (opts.currency_code || "ghs").toUpperCase(),
    }).format(n)

  const rows = opts.items
    .map(
      (i) => `
      <tr>
        <td style="padding:14px 0;border-bottom:1px solid ${BRAND_COLORS.border};vertical-align:top;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
            <tr>
              ${
                i.thumbnail
                  ? `<td width="64" style="padding-right:14px;vertical-align:top;">
                       <img src="${escapeHtml(i.thumbnail)}" alt="" width="64" height="64" style="display:block;width:64px;height:64px;border-radius:8px;border:1px solid ${BRAND_COLORS.border};object-fit:cover;">
                     </td>`
                  : ""
              }
              <td style="vertical-align:top;">
                <div style="font-size:14px;font-weight:600;color:${BRAND_COLORS.textPrimary};line-height:1.4;">${escapeHtml(i.title)}</div>
                ${
                  i.variant
                    ? `<div style="font-size:12px;color:${BRAND_COLORS.textMuted};margin-top:2px;">${escapeHtml(i.variant)}</div>`
                    : ""
                }
                <div style="font-size:12px;color:${BRAND_COLORS.textMuted};margin-top:4px;">Qty ${i.quantity} · ${fmt(i.unit_price)} ea</div>
              </td>
              <td align="right" style="vertical-align:top;font-size:14px;color:${BRAND_COLORS.textBody};white-space:nowrap;padding-left:10px;">
                ${fmt(i.unit_price * i.quantity)}
              </td>
            </tr>
          </table>
        </td>
      </tr>`
    )
    .join("")

  const totalRow = (
    label: string,
    value: number,
    bold = false,
    color?: string
  ) => `
    <tr>
      <td style="padding:6px 0;font-size:13px;color:${color || BRAND_COLORS.textMuted};${bold ? "font-weight:700;font-size:15px;color:" + (color || BRAND_COLORS.textPrimary) + ";" : ""}">${escapeHtml(label)}</td>
      <td align="right" style="padding:6px 0;font-size:13px;color:${color || BRAND_COLORS.textBody};${bold ? "font-weight:700;font-size:15px;color:" + (color || BRAND_COLORS.textPrimary) + ";" : ""}">${fmt(value)}</td>
    </tr>`

  const addr = opts.shipping_address
  const addressBlock = addr
    ? `
      <div style="margin-top:24px;padding:18px;border:1px solid ${BRAND_COLORS.border};border-radius:12px;background:#f3f0ea;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.1em;color:${BRAND_COLORS.accent};margin-bottom:8px;">DELIVER TO</div>
        <div style="font-size:13px;line-height:1.6;color:${BRAND_COLORS.textBody};">
          ${escapeHtml([addr.first_name, addr.last_name].filter(Boolean).join(" "))}<br>
          ${escapeHtml([addr.address_1, addr.address_2].filter(Boolean).join(", "))}<br>
          ${escapeHtml([addr.city, addr.province, addr.postal_code].filter(Boolean).join(", "))}<br>
          ${escapeHtml((addr.country_code || "").toUpperCase())}
        </div>
      </div>`
    : ""

  const bodyHtml = `
    <p style="margin:0 0 18px 0;">
      ${opts.customer_name ? `Thank you, <strong style="color:${BRAND_COLORS.textPrimary};">${escapeHtml(opts.customer_name)}</strong>.` : "Thank you."}
    </p>
    <p style="margin:0 0 24px 0;">
      We've received your order and it's now being processed. We'll send you an
      update as soon as it's on its way.
    </p>

    <div style="margin:0 0 8px 0;font-size:11px;font-weight:700;letter-spacing:0.1em;color:${BRAND_COLORS.accent};">ORDER ${escapeHtml(opts.order_number)}</div>

    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:8px;">
      ${rows}
    </table>

    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:18px;">
      ${totalRow("Subtotal", opts.subtotal)}
      ${opts.discount_total && opts.discount_total > 0 ? totalRow("Discount", -opts.discount_total, false, BRAND_COLORS.accent) : ""}
      ${opts.shipping_total != null ? totalRow("Delivery", opts.shipping_total) : ""}
      ${opts.tax_total != null ? totalRow("VAT, NHIL & fees", opts.tax_total) : ""}
      <tr><td colspan="2" style="padding-top:8px;border-top:1px solid ${BRAND_COLORS.border};"></td></tr>
      ${totalRow("Total", opts.total, true)}
    </table>

    ${addressBlock}`

  const bodyText =
    `Order ${opts.order_number} confirmed.\n\n` +
    opts.items
      .map(
        (i) =>
          `  • ${i.title}${i.variant ? ` (${i.variant})` : ""} — Qty ${i.quantity} — ${fmt(i.unit_price * i.quantity)}`
      )
      .join("\n") +
    `\n\nSubtotal: ${fmt(opts.subtotal)}\n` +
    (opts.discount_total && opts.discount_total > 0 ? `Discount: -${fmt(opts.discount_total)}\n` : "") +
    (opts.shipping_total != null ? `Delivery: ${fmt(opts.shipping_total)}\n` : "") +
    (opts.tax_total != null ? `VAT, NHIL & fees: ${fmt(opts.tax_total)}\n` : "") +
    `Total: ${fmt(opts.total)}\n`

  return {
    subject,
    html: renderBrandedEmail({
      preheader: `Order ${opts.order_number} confirmed · ${fmt(opts.total)}`,
      title: "Order confirmed",
      bodyHtml,
      ctaLabel: "Track your order",
      ctaUrl: trackUrl,
      footerNote:
        'Questions? Reply to this email or write to <a style="color:' +
        BRAND_COLORS.accent +
        `;" href="mailto:${supportEmail}">${supportEmail}</a>.`,
    }),
    text: renderPlainText({
      title: subject,
      body: bodyText,
      ctaLabel: "Track your order",
      ctaUrl: trackUrl,
    }),
  }
}
