import {
  adminUrl,
  detailsCard,
  escapeHtml,
  eyebrow,
  formatMoney,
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
 * Fired by the cancel/refund route (src/api/admin/pg/orders/[id]/cancel/route.ts)
 * for the one branch that is genuinely dangerous: the Paystack refund
 * succeeded, but the follow-up order cancellation then failed (e.g. Medusa
 * refuses to cancel a shipped order). The order is deliberately left ACTIVE
 * so it stays visible/retryable rather than vanishing — but that also means
 * a live order now has a refunded payment sitting under it, which nothing
 * else in the system will notice on its own. A human must reconcile it.
 *
 * Only ever sent when a refund actually went through — a plain cancellation
 * failure (mode: "none", or the refund step never ran) is not this incident.
 */

export type CancelFailedAfterRefundOptions = {
  order_id: string
  /** Customer-facing number ("PG-2026-019") when the caller could build one. */
  order_number?: string | null
  /** The amount that was successfully refunded through Paystack before cancel failed. */
  refunded_amount: number
  currency_code?: string | null
  /** Raw error message from the failed cancellation, for debugging. */
  reason?: string | null
  /** Staff member who initiated the cancel/refund. */
  actor_name?: string | null
}

export function cancelFailedAfterRefundEmail(
  opts: CancelFailedAfterRefundOptions
): {
  subject: string
  html: string
  text: string
} {
  const label = opts.order_number || opts.order_id
  const subject = `Refund succeeded but order could not be cancelled — ${label}`
  const fmt = (n: number) => formatMoney(n, opts.currency_code)

  const detailRows: DetailRow[] = [
    { label: "Order", valueHtml: escapeHtml(label) },
    {
      label: "Refunded Amount",
      valueHtml: escapeHtml(fmt(opts.refunded_amount)),
      big: true,
    },
  ]
  if (opts.actor_name) {
    detailRows.push({
      label: "Initiated By",
      valueHtml: escapeHtml(opts.actor_name),
    })
  }
  if (opts.reason) {
    detailRows.push({
      label: "Cancellation Error",
      valueHtml: escapeHtml(opts.reason),
    })
  }

  // ADMIN_URL is a separate deploy from the storefront — see base.ts's
  // adminUrl() doc. Degrades to plain text when unset, same as
  // order-completion-failed.ts.
  const admin = adminUrl()
  const actionLine = admin
    ? `The order is still ACTIVE with a refunded payment underneath it — reconcile it manually (cancel it, or reverse the refund) before the customer notices. Admin portal: <a href="${escapeHtml(admin)}">Open Admin</a>.`
    : "The order is still ACTIVE with a refunded payment underneath it — reconcile it manually (cancel it, or reverse the refund) before the customer notices."

  const bodyHtml = [
    eyebrow("Refund Alert"),
    heading("Money moved, but the order is still open"),
    statusBadge("Action Required", "rust"),
    paragraph(
      "A staff member refunded this order through the admin portal, but the follow-up cancellation then failed. The customer has already been refunded and the order is still marked active in Medusa."
    ),
    detailsCard("Details", detailRows),
    paragraph(actionLine),
  ].join("")

  const bodyText =
    "A staff member refunded this order through the admin portal, but the " +
    "follow-up cancellation then failed. The customer has already been " +
    "refunded and the order is still marked active in Medusa.\n\n" +
    `Order: ${label}\n` +
    `Refunded Amount: ${fmt(opts.refunded_amount)}\n` +
    (opts.actor_name ? `Initiated By: ${opts.actor_name}\n` : "") +
    (opts.reason ? `Cancellation Error: ${opts.reason}\n` : "") +
    "\nThe order is still ACTIVE with a refunded payment underneath it — " +
    "reconcile it manually before the customer notices."

  return {
    subject,
    html: renderBrandedEmail({
      title: subject,
      preheader: `${label} · ${fmt(opts.refunded_amount)} refunded, cancel failed`,
      bodyHtml,
    }),
    text: renderPlainText({
      title: subject,
      body: bodyText,
      ...(admin ? { ctaLabel: "Open Admin", ctaUrl: admin } : {}),
    }),
  }
}
