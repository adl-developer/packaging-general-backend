import type { AlertRow } from "../../../utils/stock-alert-diff"
import {
  detailsCard,
  escapeHtml,
  eyebrow,
  heading,
  paragraph,
  renderBrandedEmail,
  renderPlainText,
  siteUrl,
  type DetailRow,
} from "./base"

/**
 * Internal low-stock notice for the admin team — NOT a customer email.
 *
 * One email per job run covering every newly-crossed variant, not one per
 * variant: a re-stock that drops several sizes at once should not produce a
 * mailbox full of near-identical alerts. The caller (the hourly stock-alert
 * job) is responsible for only passing rows that just crossed the threshold —
 * `alertedAt` bookkeeping lives there, not in this template.
 */
export function renderStockAlertEmail(rows: AlertRow[]): {
  subject: string
  html: string
  text: string
} {
  const count = rows.length
  const subject =
    count === 1
      ? `Low stock: ${rows[0].productTitle} (${rows[0].variantTitle})`
      : `Low stock: ${count} items need restocking`

  // Product titles/SKUs are client-supplied catalog data, not operator input —
  // they land in `label`, which detailsCard escapes internally. `valueHtml`
  // here is only formatted numbers, but it's still escaped for consistency
  // with the other templates (and in case a threshold ever becomes a string).
  const detailRows: DetailRow[] = rows.map((r) => ({
    label: `${r.productTitle} — ${r.variantTitle}${r.sku ? ` (${r.sku})` : ""}`,
    valueHtml: escapeHtml(`${r.available} left · alert at ${r.threshold}`),
  }))

  const bodyHtml = [
    eyebrow("Inventory Alert"),
    heading(count === 1 ? "An item is running low" : `${count} items are running low`),
    paragraph(
      count === 1
        ? "The following item has reached its stock alert level."
        : "The following items have reached their stock alert levels."
    ),
    detailsCard("Items Below Threshold", detailRows),
    paragraph(
      `Review and restock in the admin portal: <a href="${escapeHtml(siteUrl())}">Inventory</a>.`
    ),
    paragraph(
      "You'll only get this once per item — a follow-up is sent if it drops again after recovering.",
      { muted: true, marginTop: 16 }
    ),
  ].join("")

  const bodyText =
    (count === 1
      ? "The following item has reached its stock alert level.\n\n"
      : "The following items have reached their stock alert levels.\n\n") +
    rows
      .map(
        (r) =>
          `- ${r.productTitle} — ${r.variantTitle}${r.sku ? ` (${r.sku})` : ""}: ${r.available} left, alert at ${r.threshold}`
      )
      .join("\n") +
    "\n\nReview and restock in the admin portal." +
    "\nYou'll only get this once per item — a follow-up is sent if it drops again after recovering."

  return {
    subject,
    html: renderBrandedEmail({
      title: subject,
      preheader:
        count === 1
          ? `${rows[0].productTitle} is down to ${rows[0].available}`
          : `${count} items need restocking`,
      bodyHtml,
    }),
    text: renderPlainText({
      title: subject,
      body: bodyText,
      ctaLabel: "Open Inventory",
      ctaUrl: siteUrl(),
    }),
  }
}
