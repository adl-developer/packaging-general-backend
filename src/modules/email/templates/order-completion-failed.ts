import {
  adminUrl,
  detailsCard,
  escapeHtml,
  eyebrow,
  heading,
  paragraph,
  renderBrandedEmail,
  renderPlainText,
  statusBadge,
  type DetailRow,
} from "./base"

/**
 * Internal staff alert — NOT a customer email.
 *
 * Fired when a Paystack payment succeeds but the storefront's follow-up
 * `cart.complete()` call fails — almost always because stock that was
 * available when checkout started sold out during the redirect to/from the
 * hosted Paystack payment page. The customer has been charged and no order
 * exists: a human must find out immediately to refund or fulfil manually.
 * This window is inherent to a redirect-based payment provider and can only
 * be handled, not closed — see the storefront `/checkout/callback` route for
 * the call site.
 *
 * One email per incident (not batched like stock-alert.ts) — this is rare and
 * each occurrence needs its own attention, not a rollup.
 */

export type ShortLineItem = {
  /** Product/variant title, when the caller has it. */
  title?: string | null
  /** Variant subtitle (size/material/etc.), when the caller has it. */
  variant?: string | null
  product_id?: string | null
  variant_id?: string | null
  sku?: string | null
  requested_quantity?: number | null
  available_quantity?: number | null
}

export type OrderCompletionFailedOptions = {
  /** Paystack transaction reference — the key to look up/refund the charge. */
  reference: string
  /** The Medusa cart id that failed to complete. */
  cart_id: string
  /** Customer's email, when the cart/session had one. */
  customer_email?: string | null
  /** Line items known to be short on stock, if the caller could determine them. */
  short_items?: ShortLineItem[] | null
  /** Raw error message from `cart.complete()`, for debugging. */
  reason?: string | null
}

/** "Kraft Mailer Box — Medium (SKU-123)" — best-effort label built from
 *  whatever identifiers the caller had available; never blank. */
function itemLabel(item: ShortLineItem): string {
  const parts = [item.title, item.variant].filter(
    (s): s is string => Boolean(s && s.trim())
  )
  if (parts.length) {
    return parts.join(" — ") + (item.sku ? ` (${item.sku})` : "")
  }
  // No human-readable title made it through — fall back to raw identifiers
  // rather than rendering a blank row.
  return item.variant_id || item.product_id || item.sku || "Unknown item"
}

function itemQuantityText(item: ShortLineItem): string {
  const req = item.requested_quantity
  const avail = item.available_quantity
  if (req == null && avail == null) return "Quantity unknown"
  const reqText = req == null ? "unknown" : String(req)
  const availText = avail == null ? "unknown" : String(avail)
  return `Requested ${reqText} · Available ${availText}`
}

export function orderCompletionFailedEmail(opts: OrderCompletionFailedOptions): {
  subject: string
  html: string
  text: string
} {
  const subject = `Payment succeeded but order failed to complete — ${opts.reference}`

  const detailRows: DetailRow[] = [
    { label: "Paystack Reference", valueHtml: escapeHtml(opts.reference) },
    { label: "Cart ID", valueHtml: escapeHtml(opts.cart_id) },
  ]
  if (opts.customer_email) {
    detailRows.push({
      label: "Customer Email",
      valueHtml: escapeHtml(opts.customer_email),
    })
  }
  if (opts.reason) {
    detailRows.push({ label: "Error", valueHtml: escapeHtml(opts.reason) })
  }

  const shortItems = opts.short_items ?? []
  const itemRows: DetailRow[] = shortItems.map((item) => ({
    label: itemLabel(item),
    valueHtml: escapeHtml(itemQuantityText(item)),
  }))

  // ADMIN_URL is a separate deploy from the storefront (siteUrl()) — a
  // staff-facing link must never point at the customer site. Degrades to a
  // plain-text instruction when unset, same as stock-alert.ts.
  const admin = adminUrl()
  const actionLine = admin
    ? `Review the cart and the Paystack transaction, then refund or manually fulfil as appropriate. Admin portal: <a href="${escapeHtml(admin)}">Open Admin</a>.`
    : "Review the cart and the Paystack transaction, then refund or manually fulfil as appropriate."

  const bodyHtml = [
    eyebrow("Payment Alert"),
    heading("A payment succeeded but the order could not be completed"),
    statusBadge("Action Required", "rust"),
    paragraph(
      "Paystack confirmed this payment, but Medusa refused to complete the cart into an order — almost always because stock that was available at checkout time sold out before the customer returned from the hosted payment page. The customer has been charged and no order exists yet."
    ),
    detailsCard("Payment Details", detailRows),
    itemRows.length ? detailsCard("Items Short On Stock", itemRows) : "",
    paragraph(actionLine),
  ].join("")

  const bodyText =
    "Paystack confirmed this payment, but Medusa refused to complete the cart " +
    "into an order — almost always because stock that was available at " +
    "checkout time sold out before the customer returned from the hosted " +
    "payment page. The customer has been charged and no order exists yet.\n\n" +
    `Paystack Reference: ${opts.reference}\n` +
    `Cart ID: ${opts.cart_id}\n` +
    (opts.customer_email ? `Customer Email: ${opts.customer_email}\n` : "") +
    (opts.reason ? `Error: ${opts.reason}\n` : "") +
    (itemRows.length
      ? "\nItems Short On Stock:\n" +
        shortItems
          .map((item) => `- ${itemLabel(item)}: ${itemQuantityText(item)}`)
          .join("\n") +
        "\n"
      : "") +
    "\nReview the cart and the Paystack transaction, then refund or manually " +
    "fulfil as appropriate."

  return {
    subject,
    html: renderBrandedEmail({
      title: subject,
      preheader: `${opts.reference} · cart ${opts.cart_id}`,
      bodyHtml,
    }),
    text: renderPlainText({
      title: subject,
      body: bodyText,
      // Omitted entirely (not the storefront) when ADMIN_URL isn't set.
      ...(admin ? { ctaLabel: "Open Admin", ctaUrl: admin } : {}),
    }),
  }
}
