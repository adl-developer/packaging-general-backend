import {
  detailsCard,
  divider,
  escapeHtml,
  eyebrow,
  heading,
  paragraph,
  renderBrandedEmail,
  renderPlainText,
  type DetailRow,
} from "./base"

/**
 * Internal "someone pressed the feedback button" email — NOT a customer email.
 *
 * The point of this message is to let whoever reads it reproduce the problem
 * without asking the reporter anything, so the captured application state is
 * rendered twice: a readable table of the top-level sections for skimming,
 * and the raw JSON underneath for pasting into a debugging session.
 */
export type FeedbackEmailInput = {
  title: string
  message: string
  context: Record<string, unknown>
  reporter: { email?: string; customerId?: string } | null
  /** What the reporter typed into the optional Name / Phone / Email fields. */
  contact?: { name?: string; phone?: string; email?: string } | null
  /** ISO timestamp of when the backend received it. */
  receivedAt: string
}

export function renderFeedbackEmail(input: FeedbackEmailInput): {
  subject: string
  html: string
  text: string
} {
  const subject = `[Storefront feedback] ${input.title}`
  const reporterLabel = input.reporter?.email
    ? input.reporter.email +
      (input.reporter.customerId ? ` (${input.reporter.customerId})` : "")
    : "Anonymous (not signed in)"

  const sections = Object.entries(input.context ?? {})
  const hasContext = sections.length > 0
  const rawJson = hasContext ? JSON.stringify(input.context, null, 2) : ""

  // The typed contact details lead: they are how the team follows up. Absent
  // fields print "-" so a reader can tell "not given" from "lost".
  const c = input.contact ?? {}
  const contactRows: [string, string][] = [
    ["Name", c.name || "-"],
    ["Phone", c.phone || "-"],
    ["Email", c.email || "-"],
  ]

  // detailsCard escapes labels itself; values are pre-escaped HTML.
  const metaRows: DetailRow[] = [
    ...contactRows.map(([label, value]) => ({ label, valueHtml: escapeHtml(value) })),
    { label: "Account", valueHtml: escapeHtml(reporterLabel) },
    { label: "Received", valueHtml: escapeHtml(input.receivedAt) },
  ]

  // Own table for the context: detailsCard right-aligns a narrow value cell,
  // which is fine for "Order total" and unreadable for a 15-line JSON blob.
  const contextTable = `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:24px;">
      <tr><td style="border:1px solid #c4bcb0;border-radius:10px;padding:21px 25px;background:#f7f5f2;">
        <p style="margin:0 0 12px 0;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:16px;font-weight:bold;letter-spacing:1.32px;text-transform:uppercase;color:#7a7575;">Captured application state</p>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${sections
          .map(
            ([key, value], i) => `
          ${i > 0 ? `<tr><td colspan="2" style="height:1px;line-height:1px;font-size:0;background:#c4bcb0;opacity:0.5;">&nbsp;</td></tr>` : ""}
          <tr>
            <td valign="top" style="padding:10px 12px 10px 0;width:120px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;letter-spacing:0.96px;text-transform:uppercase;color:#7a7575;">${escapeHtml(key)}</td>
            <td valign="top" style="padding:10px 0;font-family:Consolas,Menlo,monospace;font-size:12px;line-height:18px;color:#3d3428;white-space:pre-wrap;word-break:break-word;">${escapeHtml(summarise(value))}</td>
          </tr>`
          )
          .join("")}</table>
      </td></tr>
    </table>`

  const bodyHtml = [
    eyebrow("Storefront feedback"),
    heading(escapeHtml(input.title)),
    paragraph(escapeHtml(input.message).replace(/\r?\n/g, "<br>")),
    detailsCard("Reporter", metaRows),
    hasContext
      ? contextTable
      : paragraph("No context was captured with this report."),
    hasContext
      ? divider() +
        `<pre style="margin:12px 0 0;padding:12px;background:#f7f5f2;border:1px solid #c4bcb0;border-radius:8px;font-family:Consolas,Menlo,monospace;font-size:11px;line-height:1.45;white-space:pre-wrap;word-break:break-word">${escapeHtml(
          rawJson
        )}</pre>`
      : "",
  ].join("")

  const html = renderBrandedEmail({
    title: subject,
    preheader: input.message.slice(0, 120),
    bodyHtml,
  })

  const text = renderPlainText({
    title: subject,
    body: [
      input.message,
      "",
      ...contactRows.map(([label, value]) => `${label}: ${value}`),
      `Account: ${reporterLabel}`,
      `Received: ${input.receivedAt}`,
      "",
      hasContext
        ? `Captured application state:\n${rawJson}`
        : "No context was captured with this report.",
    ].join("\n"),
  })

  return { subject, html, text }
}

/** One-line-per-section rendering for the readable table. Primitives print
 *  as-is; objects and arrays as pretty JSON so nested facts stay legible. */
function summarise(value: unknown): string {
  if (value === null || value === undefined) return "-"
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return JSON.stringify(value, null, 2)
}
