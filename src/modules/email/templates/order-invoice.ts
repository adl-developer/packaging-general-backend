import {
  BRAND_COLORS,
  contactLine,
  ctaButtons,
  divider,
  escapeAttr,
  escapeHtml,
  eyebrow,
  formatMoney,
  heading,
  itemsTable,
  paragraph,
  renderBrandedEmail,
  renderPlainText,
  TotalsLine,
} from "./base"
import { InvoiceBreakdown } from "../../../utils/invoice-breakdown"

/**
 * The emailed receipt — the "Email Receipt" button in the storefront's
 * receipt dialog (components/track-order/invoice-dialog.tsx) and the admin
 * portal's "Email to customer".
 *
 * This is a TAX DOCUMENT, not a re-send of the order confirmation. It mirrors
 * the on-screen dialog section for section: seller/receipt header, Bill To,
 * itemized lines, the Ghana levy breakdown, the Total Amount card, and the
 * E-VAT receipt block with its QR code. Anything that changes here should
 * change in the dialog too, and vice versa.
 *
 * The QR is attached inline (Content-ID) rather than hot-linked, so it renders
 * without a round-trip to our host and survives offline/forwarded mail. It
 * encodes the opaque `?t=…&invoice=1` tracking link — scanning it on a phone
 * opens this same receipt. No email address or order number is in the code.
 *
 * ⚠ The customer-facing COPY says "Receipt" (2026-08-11); the identifiers,
 * the file name and the `?invoice=1` param still say invoice, deliberately.
 * Every receipt already sent and every QR already printed encodes that param —
 * renaming it would break links that are in customers' hands.
 */

const C = BRAND_COLORS
const FONT = "Arial, Helvetica, sans-serif"

/** Content-ID linking the attached QR PNG to its <img> in the body. */
export const INVOICE_QR_CID = "invoice-qr"

export type InvoiceItemLine = {
  title: string
  /** "Standard • Kraft • No Printing" — the variant options, as on screen. */
  specs?: string | null
  quantity: number
  unit_price: number
  thumbnail?: string | null
}

export type InvoiceBillTo = {
  name: string
  email: string
  phone?: string | null
  address?: string | null
}

/** GRA e-invoicing fields. All "—" until GRA onboarding issues real data. */
export type InvoiceEvat = {
  sdcId: string
  receiptNumber: string
  internalData: string
  receiptCounter: string
  mrc: string
  dateTime: string
  lineItemCount: string
}

export const EVAT_PENDING: InvoiceEvat = {
  sdcId: "—",
  receiptNumber: "—",
  internalData: "—",
  receiptCounter: "—",
  mrc: "—",
  dateTime: "—",
  lineItemCount: "—",
}

export type OrderInvoiceEmailOptions = {
  /** Formatted customer-facing number, e.g. "PG-2026-019". */
  order_number: string
  /** "pickup" labels the fee row "Pickup" (self-pickup, 2026-09-22). */
  fulfillment_method?: "delivery" | "pickup" | null
  invoice_date: string
  bill_to: InvoiceBillTo
  items: InvoiceItemLine[]
  breakdown: InvoiceBreakdown
  currency_code: string
  evat?: InvoiceEvat
  /** Opaque tracking link (`?t=…`). */
  track_url: string
  /** Same link with `&invoice=1` — opens the invoice dialog directly. */
  invoice_url: string
  /** Content-ID of the attached QR PNG. Omitted → the QR block degrades to a
   *  plain link, never a broken image. */
  qr_cid?: string | null
}

/* ───────────────────────────── local blocks ───────────────────────────── */

/** Rust-tinted card — the dialog's company/invoice header and total cards. */
function accentCard(innerHtml: string, marginTop = 24): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:${marginTop}px;">
      <tr>
        <td bgcolor="#f7efec" style="border:1px solid rgba(150,64,34,0.2);border-radius:10px;padding:20px 24px;">
          ${innerHtml}
        </td>
      </tr>
    </table>`
}

/** Seller (left) / receipt details (right); stacks on narrow screens. */
function sellerCard(orderNumber: string, invoiceDate: string): string {
  return accentCard(`
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
            <tr>
              <td class="stack" width="50%" style="vertical-align:top;">
                <p style="margin:0;font-family:${FONT};font-size:16px;line-height:23px;font-weight:bold;color:${C.dark};">Packaging General</p>
                <p style="margin:4px 0 0 0;font-family:${FONT};font-size:13px;line-height:20px;color:${C.muted};">Digital-first packaging platform</p>
                <p style="margin:0;font-family:${FONT};font-size:13px;line-height:20px;color:${C.muted};">Accra, Ghana</p>
              </td>
              <td class="stack" width="50%" align="right" style="vertical-align:top;text-align:right;">
                <p style="margin:0;font-family:${FONT};font-size:16px;line-height:23px;font-weight:bold;color:${C.dark};">Receipt Details</p>
                <p style="margin:4px 0 0 0;font-family:${FONT};font-size:13px;line-height:20px;color:${C.muted};">Order #: ${escapeHtml(orderNumber)}</p>
                <p style="margin:0;font-family:${FONT};font-size:13px;line-height:20px;color:${C.muted};">Date: ${escapeHtml(invoiceDate || "—")}</p>
              </td>
            </tr>
          </table>`)
}

function billToBlock(billTo: InvoiceBillTo): string {
  const lines = [billTo.name, billTo.email, billTo.phone, billTo.address]
    .filter((v): v is string => Boolean(v && v !== "—"))
    .map(
      (v, i) =>
        `<p style="margin:${i === 0 ? 0 : 2}px 0 0 0;font-family:${FONT};font-size:13px;line-height:20px;color:${C.muted};word-break:break-word;">${escapeHtml(v)}</p>`
    )
    .join("")

  return `
    <p style="margin:24px 0 0 0;font-family:${FONT};font-size:11px;line-height:16px;font-weight:bold;letter-spacing:1.32px;text-transform:uppercase;color:${C.muted};">Bill To</p>
    <div style="margin-top:8px;">${lines}</div>`
}

/** Big "Total Amount / GH₵ 1,056.00" card, as in the dialog. */
function totalCard(amountLabel: string): string {
  return accentCard(`
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
            <tr>
              <td style="vertical-align:middle;">
                <p style="margin:0;font-family:${FONT};font-size:17px;line-height:25px;font-weight:bold;color:${C.dark};">Total Amount</p>
              </td>
              <td align="right" style="text-align:right;vertical-align:middle;">
                <p style="margin:0;font-family:${FONT};font-size:26px;line-height:34px;font-weight:bold;color:${C.rust};white-space:nowrap;">${escapeHtml(amountLabel)}</p>
              </td>
            </tr>
          </table>
          <p style="margin:8px 0 0 0;font-family:${FONT};font-size:11px;line-height:17px;color:${C.muted};">Includes all applicable taxes and fees</p>`)
}

/** E-VAT receipt block + the inline QR. */
function evatCard(
  evat: InvoiceEvat,
  invoiceUrl: string,
  qrCid?: string | null
): string {
  const rows: [string, string][] = [
    ["SDC ID", evat.sdcId],
    ["Receipt Number", evat.receiptNumber],
    ["Internal Data", evat.internalData],
    ["Receipt Counter", evat.receiptCounter],
    ["MRC", evat.mrc],
    ["Date & Time", evat.dateTime],
    ["Line Item Count", evat.lineItemCount],
  ]

  const rowsHtml = rows
    .map(
      ([label, value]) => `
            <tr>
              <td style="padding:3px 12px 3px 0;font-family:${FONT};font-size:11px;line-height:17px;color:${C.muted};vertical-align:top;white-space:nowrap;">${escapeHtml(label)}</td>
              <td align="right" style="padding:3px 0;font-family:Courier New, Courier, monospace;font-size:11px;line-height:17px;color:${C.dark};text-align:right;vertical-align:top;word-break:break-all;">${escapeHtml(value)}</td>
            </tr>`
    )
    .join("")

  // With no attachment the QR degrades to the link it would have encoded —
  // never a broken-image icon.
  const qrBlock = qrCid
    ? `
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:18px auto 0 auto;">
            <tr>
              <td align="center" bgcolor="#ffffff" style="border:1px solid ${C.line};border-radius:10px;padding:10px;">
                <img src="cid:${escapeAttr(qrCid)}" alt="QR code — scan to open this receipt" width="150" height="150" style="display:block;width:150px;height:150px;border:0;outline:none;">
              </td>
            </tr>
          </table>
          <p style="margin:10px 0 0 0;font-family:${FONT};font-size:11px;line-height:17px;color:${C.muted};text-align:center;">Scan to open this receipt on your phone</p>`
    : `
          <p style="margin:18px 0 0 0;font-family:${FONT};font-size:11px;line-height:17px;color:${C.muted};text-align:center;">
            <a href="${escapeAttr(invoiceUrl)}" style="color:${C.rust};text-decoration:underline;">Open this receipt on your phone</a>
          </p>`

  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:24px;">
      <tr>
        <td bgcolor="${C.box}" style="border:1px solid ${C.line};border-radius:10px;padding:20px 24px;">
          <p style="margin:0 0 10px 0;font-family:${FONT};font-size:11px;line-height:16px;font-weight:bold;letter-spacing:1.32px;text-transform:uppercase;color:${C.muted};">E-VAT Receipt Information</p>
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${rowsHtml}</table>
          ${qrBlock}
        </td>
      </tr>
    </table>`
}

/* ───────────────────────────── template ───────────────────────────── */

export function orderInvoiceEmail(opts: OrderInvoiceEmailOptions) {
  const b = opts.breakdown
  const evat = opts.evat ?? EVAT_PENDING
  const fmt = (n: number) => formatMoney(n, opts.currency_code)
  const subject = `Receipt ${opts.order_number} — Packaging General`

  // Same order and labels as the dialog's charge column.
  const totalsLines: TotalsLine[] = [
    { label: "Subtotal", value: fmt(b.subtotal) },
    { label: "Platform Fee", value: fmt(b.platformFee) },
    {
      label: opts.fulfillment_method === "pickup" ? "Pickup" : "Delivery Fee",
      value: fmt(b.deliveryFee),
    },
  ]
  if (b.discount > 0) {
    totalsLines.push({ label: "Discount", value: `−${fmt(b.discount)}` })
  }
  totalsLines.push(
    { label: "Total Before Tax", value: fmt(b.totalBeforeTax), strong: true },
    { label: "VAT (15%)", value: fmt(b.vat) },
    { label: "NHIL (2.5%)", value: fmt(b.nhil) },
    { label: "GETFund (2.5%)", value: fmt(b.getfund) }
  )

  // No grand-total row here — the Total Amount card below carries it, so the
  // same figure isn't printed twice back to back.
  const itemsHtml = itemsTable({
    rows: opts.items.map((i) => ({
      title: i.title,
      subtitle: i.specs || null,
      quantity: i.quantity,
      unit_price: i.unit_price,
      thumbnail: i.thumbnail,
    })),
    fmt,
    totals: { lines: totalsLines },
  })

  const bodyHtml = `
    ${eyebrow(`Receipt · ${opts.order_number}`)}
    ${heading("Your receipt")}
    ${divider(20)}
    ${paragraph(
      `Here's the full receipt for order <strong>${escapeHtml(opts.order_number)}</strong>, including the itemized breakdown and VAT details. Keep it for your records — you can reopen it any time from the tracking page.`
    )}
    ${sellerCard(opts.order_number, opts.invoice_date)}
    ${billToBlock(opts.bill_to)}
    ${divider(20)}
    <p style="margin:24px 0 0 0;font-family:${FONT};font-size:11px;line-height:16px;font-weight:bold;letter-spacing:1.32px;text-transform:uppercase;color:${C.muted};">Items</p>
    ${itemsHtml}
    ${totalCard(fmt(b.total))}
    ${evatCard(evat, opts.invoice_url, opts.qr_cid)}
    ${ctaButtons(
      { label: "View Receipt", url: opts.invoice_url },
      { label: "Track My Order", url: opts.track_url }
    )}
    ${contactLine()}`

  const bodyText =
    `Receipt for order ${opts.order_number}\n` +
    `Date: ${opts.invoice_date || "—"}\n\n` +
    "Packaging General · Digital-first packaging platform · Accra, Ghana\n\n" +
    "BILL TO\n" +
    [
      opts.bill_to.name,
      opts.bill_to.email,
      opts.bill_to.phone,
      opts.bill_to.address,
    ]
      .filter((v) => v && v !== "—")
      .map((v) => `  ${v}`)
      .join("\n") +
    "\n\nITEMS\n" +
    opts.items
      .map(
        (i) =>
          `  • ${i.title}${i.specs ? ` (${i.specs})` : ""} — Qty ${i.quantity} × ${fmt(i.unit_price)} = ${fmt(i.unit_price * i.quantity)}`
      )
      .join("\n") +
    "\n\n" +
    totalsLines.map((l) => `${l.label}: ${l.value}`).join("\n") +
    `\nTOTAL AMOUNT: ${fmt(b.total)}\n` +
    "Includes all applicable taxes and fees.\n\n" +
    "E-VAT RECEIPT INFORMATION\n" +
    `  SDC ID: ${evat.sdcId}\n` +
    `  Receipt Number: ${evat.receiptNumber}\n` +
    `  Internal Data: ${evat.internalData}\n` +
    `  Receipt Counter: ${evat.receiptCounter}\n` +
    `  MRC: ${evat.mrc}\n` +
    `  Date & Time: ${evat.dateTime}\n` +
    `  Line Item Count: ${evat.lineItemCount}`

  return {
    subject,
    html: renderBrandedEmail({
      preheader: `Receipt ${opts.order_number} · ${fmt(b.total)}`,
      title: subject,
      bodyHtml,
    }),
    text: renderPlainText({
      title: subject,
      body: bodyText,
      ctaLabel: "View Receipt",
      ctaUrl: opts.invoice_url,
      secondaryCtaLabel: "Track My Order",
      secondaryCtaUrl: opts.track_url,
    }),
  }
}
