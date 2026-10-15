import { primaryFrontendUrl } from "../../../utils/frontend-url"
import type { ChargeRow } from "../../../utils/charge-breakdown"
import { businessHoursLines } from "../../../utils/business-hours-lines"
import { defaultBusinessHours } from "../../../api/admin/pg/settings/site-content"
/**
 * Branded responsive email layout for Packaging General.
 *
 * Visual spec: Figma "Account Emails" (3385:2595) + "Order Lifecycle"
 * (3388:5289) frames — dark header with lavender "P" mark, 4px lavender
 * accent bar, white body, dark footer (tagline / community pill / business
 * hours / legal links).
 *
 * Uses table-based markup + inline styles — required for broad email client
 * support (Outlook/Gmail/Apple Mail). Brand tokens kept in sync with the
 * storefront Tailwind theme.
 */

export type BrandedEmailOptions = {
  preheader?: string
  /** Used for the <title> tag only — the visual heading lives in bodyHtml. */
  title: string
  /** Full white-panel content, composed from the block helpers below. */
  bodyHtml: string
  /** Storefront to link back to (the one the customer used); absent = primary. */
  siteUrl?: string | null
}

const COLORS = {
  bg: "#e8e5de",
  panel: "#fefdfb",
  dark: "#3d3428",
  onDark: "#fefdfb",
  lavender: "#b8a8d9",
  line: "#c4bcb0",
  muted: "#7a7575",
  divider: "#e8e5de",
  box: "#f7f5f2",
  boxAlt: "#f5f2ea",
  iconCircle: "#f0edf7",
  rust: "#964022",
  textPrimary: "#3d3428",
  textBody: "#3d3428",
  textMuted: "#7a7575",
  accent: "#964022",
  border: "#c4bcb0",
}

const FONT = "Arial, Helvetica, sans-serif"

export function siteUrl(): string {
  return primaryFrontendUrl()
}

/**
 * The admin portal's origin — a SEPARATE deploy from the storefront (its own
 * port locally, its own Vercel/host in prod). There is no honest fallback to
 * `siteUrl()` here: an admin-facing email that links "Inventory" to the
 * customer storefront sends staff to the wrong app. Returns null when unset
 * so callers can degrade to plain text instead of promising a link that
 * doesn't go anywhere useful.
 */
export function adminUrl(): string | null {
  const raw = process.env.ADMIN_URL
  if (!raw || !raw.trim()) return null
  return raw.trim().replace(/\/+$/, "")
}

/**
 * Turn a tracking link into an invoice link — the track page opens the
 * invoice dialog when `invoice=1` is present. Every "View Invoice" CTA must
 * go through this; a bare track URL just drops the customer on the tracking
 * page with no invoice in sight. Handles both the token link (already has a
 * query) and the bare `/track-order` fallback.
 */
export function toInvoiceUrl(trackUrl: string): string {
  return `${trackUrl}${trackUrl.includes("?") ? "&" : "?"}invoice=1`
}

/**
 * Official support line, for calls AND WhatsApp chat (client, 2026-09-28).
 * Twin of the storefront's `SUPPORT_PHONE` in `src/lib/whatsapp.ts`; nothing
 * checks the two against each other.
 */
export const SUPPORT_PHONE = "+233591207616"
export const SUPPORT_PHONE_DISPLAY = "+233 59 120 7616"
export const SUPPORT_WHATSAPP_URL = "https://wa.me/233591207616"

/** The public "contact PG" address shown in every email (client,
 *  2026-09-29: hello@, was info@ via EMAIL_REPLY_TO). Deliberately NOT
 *  derived from EMAIL_REPLY_TO any more: where replies land and what we
 *  print are separate settings. */
export function supportEmail(): string {
  return process.env.EMAIL_SUPPORT_ADDRESS || "hello@packaginggeneral.com"
}

/** "GH₵ 1,050.00" — Intl currency with a space after the symbol (per Figma). */
export function formatMoney(n: number, currencyCode?: string | null): string {
  return new Intl.NumberFormat("en-GH", {
    style: "currency",
    currency: (currencyCode || "ghs").toUpperCase(),
  })
    .format(n)
    .replace(/^([^\d\s-]+)/, "$1 ")
}

/* ─────────────────────────── block helpers ─────────────────────────── */

/** Small uppercase eyebrow line, e.g. "HELLO, AMARA" / "WELCOME ABOARD". */
export function eyebrow(text: string, center = false): string {
  return `<p style="margin:0;font-family:${FONT};font-size:12px;line-height:18px;letter-spacing:0.72px;text-transform:uppercase;color:${COLORS.muted};${center ? "text-align:center;" : ""}">${escapeHtml(text)}</p>`
}

/** Main heading — 26px bold. */
export function heading(text: string, center = false): string {
  return `<h1 style="margin:6px 0 0 0;font-family:${FONT};font-size:26px;line-height:35px;font-weight:bold;color:${COLORS.dark};${center ? "text-align:center;" : ""}">${escapeHtml(text)}</h1>`
}

/** Body paragraph — 15px/26. Pass pre-escaped HTML (may contain <strong>). */
export function paragraph(
  html: string,
  opts: { center?: boolean; muted?: boolean; marginTop?: number } = {}
): string {
  const mt = opts.marginTop ?? 28
  return `<p style="margin:${mt}px 0 0 0;font-family:${FONT};font-size:15px;line-height:26px;color:${opts.muted ? COLORS.muted : COLORS.dark};${opts.center ? "text-align:center;" : ""}">${html}</p>`
}

/** 1px divider in the body area. */
export function divider(marginTop = 20): string {
  return `<div style="margin-top:${marginTop}px;height:1px;line-height:1px;font-size:0;background:${COLORS.divider};">&nbsp;</div>`
}

export type BadgeTone = "lavender" | "rust"

/** Small uppercase pill badge, e.g. "CONFIRMED" / "DELAYED". */
export function statusBadge(label: string, tone: BadgeTone = "lavender"): string {
  const bg = tone === "rust" ? COLORS.rust : COLORS.lavender
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;">
      <tr>
        <td bgcolor="${bg}" style="border-radius:999px;padding:5px 14px;">
          <span style="font-family:${FONT};font-size:10px;line-height:15px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${COLORS.onDark};">${escapeHtml(label)}</span>
        </td>
      </tr>
    </table>`
}

/** 72px round icon circle with a centered emoji (account emails). */
export function iconCircle(emoji: string): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto;">
      <tr>
        <td align="center" bgcolor="${COLORS.iconCircle}" width="72" height="72" style="width:72px;height:72px;border-radius:36px;font-family:${FONT};font-size:32px;line-height:72px;text-align:center;">${emoji}</td>
      </tr>
    </table>`
}

/** Light framed note box (link-expiry warnings etc.). Pass HTML. */
export function infoBox(html: string): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:32px;">
      <tr>
        <td bgcolor="${COLORS.box}" style="border:1px solid ${COLORS.line};border-radius:10px;padding:17px 25px;font-family:${FONT};font-size:13px;line-height:21px;color:${COLORS.muted};text-align:center;">${html}</td>
      </tr>
    </table>`
}

export type DetailRow = {
  label: string
  /** Pre-escaped HTML for the right-hand value. */
  valueHtml: string
  /** Bold 17px value (totals). */
  big?: boolean
}

/** "Order Details" style card: uppercase title + label/value rows. */
export function detailsCard(title: string, rows: DetailRow[]): string {
  const rowsHtml = rows
    .map(
      (r, i) => `
      ${i > 0 ? `<tr><td colspan="2" style="height:1px;line-height:1px;font-size:0;background:${COLORS.line};opacity:0.5;">&nbsp;</td></tr>` : ""}
      <tr>
        <td style="padding:12px 0;font-family:${FONT};font-size:12px;line-height:18px;letter-spacing:0.96px;text-transform:uppercase;color:${COLORS.muted};vertical-align:middle;">${escapeHtml(r.label)}</td>
        <td align="right" style="padding:12px 0 12px 12px;font-family:${FONT};font-size:${r.big ? 17 : 14}px;line-height:${r.big ? 25 : 21}px;${r.big ? "font-weight:bold;" : ""}color:${COLORS.dark};text-align:right;vertical-align:middle;">${r.valueHtml}</td>
      </tr>`
    )
    .join("")

  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:24px;">
      <tr>
        <td bgcolor="${COLORS.box}" style="border:1px solid ${COLORS.line};border-radius:10px;padding:21px 25px;">
          <p style="margin:0 0 12px 0;font-family:${FONT};font-size:11px;line-height:16px;font-weight:bold;letter-spacing:1.32px;text-transform:uppercase;color:${COLORS.muted};">${escapeHtml(title)}</p>
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${rowsHtml}</table>
        </td>
      </tr>
    </table>`
}

/** Right-hand pill value for a detailsCard row (e.g. Status → CONFIRMED). */
export function badgeValue(label: string, tone: BadgeTone = "lavender"): string {
  const bg = tone === "rust" ? COLORS.rust : COLORS.lavender
  return `<span style="display:inline-block;background:${bg};border-radius:999px;padding:3px 12px;font-family:${FONT};font-size:11px;line-height:16px;font-weight:bold;color:${COLORS.onDark};">${escapeHtml(label)}</span>`
}

/**
 * Bordered card with N equal columns separated by vertical rules —
 * "ORDER NUMBER · ORDER DATE · DELIVERY" strip on the confirmation email.
 */
export function infoColumnsCard(cols: { label: string; value: string }[]): string {
  const cells = cols
    .map(
      (c, i) => `
      <td width="${Math.round(100 / cols.length)}%" style="padding:14px 16px;${i > 0 ? `border-left:1px solid ${COLORS.divider};` : ""}vertical-align:top;">
        <p style="margin:0;font-family:${FONT};font-size:10px;line-height:15px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${COLORS.muted};">${escapeHtml(c.label)}</p>
        <p style="margin:6px 0 0 0;font-family:${FONT};font-size:13px;line-height:19px;font-weight:bold;color:${COLORS.dark};">${escapeHtml(c.value)}</p>
      </td>`
    )
    .join("")
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:24px;">
      <tr>
        <td bgcolor="${COLORS.box}" style="border:1px solid ${COLORS.line};border-radius:10px;padding:0;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr>${cells}</tr></table>
        </td>
      </tr>
    </table>`
}

/** Light card with a leading icon — "📍 SHIPPING TO / Amara Mensah · …". */
export function iconInfoCard(icon: string, label: string, text: string): string {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:16px;">
      <tr>
        <td bgcolor="${COLORS.box}" style="border:1px solid ${COLORS.line};border-radius:10px;padding:16px 20px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
            <tr>
              <td width="24" style="font-family:${FONT};font-size:14px;line-height:20px;vertical-align:top;">${icon}</td>
              <td style="vertical-align:top;">
                <p style="margin:0;font-family:${FONT};font-size:10px;line-height:15px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${COLORS.muted};">${escapeHtml(label)}</p>
                <p style="margin:5px 0 0 0;font-family:${FONT};font-size:13px;line-height:20px;color:${COLORS.dark};">${escapeHtml(text)}</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>`
}

export type ItemsTableRow = {
  title: string
  /** Muted spec subline under the title, e.g. variant / customization. */
  subtitle?: string | null
  quantity: number
  /** When any row has a unit price (and `fmt` is given), UNIT + AMOUNT columns render. */
  unit_price?: number | null
  thumbnail?: string | null
}

export type TotalsLine = {
  label: string
  value: string
  /** Renders bold above a rule — a subtotal boundary, e.g. "Total Before Tax". */
  strong?: boolean
}

/**
 * The charge ladder (`utils/charge-breakdown.ts`) as email totals lines —
 * Subtotal → Discount → Delivery → Platform Fee → VAT → NHIL → GETFund —
 * plus the Total row separately, labelled by the caller ("Total Paid",
 * "Order Total"). Every email that shows money renders through this, so they
 * can't drift from each other or from the tracking page.
 */
export function chargeTotalsLines(
  rows: readonly ChargeRow[],
  fmt: (n: number) => string,
  totalLabel = "Total"
): { lines: TotalsLine[]; total: TotalsLine | null } {
  const lines: TotalsLine[] = []
  let total: TotalsLine | null = null
  for (const r of rows) {
    if (r.key === "total") {
      total = { label: totalLabel, value: fmt(r.amount) }
      continue
    }
    lines.push({
      label: r.label,
      value: r.free ? "Free" : r.negative ? `−${fmt(r.amount)}` : fmt(r.amount),
    })
  }
  return { lines, total }
}

/**
 * Itemized product table — order confirmation / any email with multiple
 * products. Bordered card: uppercase header strip (ITEM · QTY · UNIT ·
 * AMOUNT), one row per product with a 40px thumbnail + bold title + muted
 * spec subline, then optional totals lines and a bold "TOTAL PAID" row.
 *
 * With price columns, TWO complete tables are emitted and swapped by the
 * ≤600px media query (`hide-sm` / `show-sm`): a 5-column desktop table and
 * a 3-column mobile table where QTY × UNIT become a subline in the item
 * cell. Hiding individual columns instead breaks the grid — `display:none`
 * cells shift later cells left while colspan rows keep the phantom columns
 * alive, and zero-width columns still soak up slack at wider widths.
 * Clients without media-query support (Outlook) see the desktop table.
 */
export function itemsTable(opts: {
  rows: ItemsTableRow[]
  /** Currency formatter; required for the price columns / totals. */
  fmt?: (n: number) => string
  /** `total` is optional — omit it when a separate total card follows, so the
   *  same figure isn't stated twice back to back. */
  totals?: { lines: TotalsLine[]; total?: TotalsLine | null } | null
}): string {
  const fmt = opts.fmt
  const showPrices = !!fmt && opts.rows.some((r) => r.unit_price != null)

  const th = (
    text: string,
    opts2: { first?: boolean; last?: boolean; right?: boolean; span?: number } = {}
  ) =>
    `<td${opts2.span ? ` colspan="${opts2.span}"` : ""} align="${opts2.right ? "right" : "left"}" bgcolor="${COLORS.box}" style="padding:10px ${opts2.last ? 16 : 8}px 10px ${opts2.first ? 16 : 8}px;font-family:${FONT};font-size:10px;line-height:15px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${COLORS.muted};${opts2.right ? "text-align:right;" : ""}${opts2.first ? "border-radius:9px 0 0 0;" : ""}${opts2.last ? "border-radius:0 9px 0 0;" : ""}">${escapeHtml(text)}</td>`

  const thumbCell = (r: ItemsTableRow) => {
    const thumb = r.thumbnail
      ? `<img src="${escapeAttr(r.thumbnail)}" alt="" width="40" height="40" style="display:block;width:40px;height:40px;border-radius:8px;border:0;outline:none;object-fit:cover;">`
      : `<div style="width:40px;height:40px;border-radius:8px;background:${COLORS.iconCircle};font-size:18px;line-height:40px;text-align:center;">📦</div>`
    return `<td width="40" style="padding:14px 0 14px 16px;vertical-align:middle;">${thumb}</td>`
  }

  const qtyLabel = (r: ItemsTableRow) =>
    r.quantity > 0 ? new Intl.NumberFormat("en-GH").format(r.quantity) : "-"

  const itemCell = (r: ItemsTableRow, withQtyLine: boolean) => {
    const subtitle = r.subtitle
      ? `<p style="margin:2px 0 0 0;font-family:${FONT};font-size:12px;line-height:17px;color:${COLORS.muted};">${escapeHtml(r.subtitle)}</p>`
      : ""
    // Mobile "500 × GH₵ 2.10" line standing in for the QTY / UNIT columns.
    const qtyLine =
      withQtyLine && fmt
        ? `<p style="margin:3px 0 0 0;font-family:${FONT};font-size:12px;line-height:17px;color:${COLORS.dark};white-space:nowrap;">${qtyLabel(r)}${r.unit_price != null ? ` × ${escapeHtml(fmt(r.unit_price))}` : ""}</p>`
        : ""
    return `<td style="padding:14px 8px 14px 12px;vertical-align:middle;">
          <p style="margin:0;font-family:${FONT};font-size:13px;line-height:19px;font-weight:bold;color:${COLORS.dark};">${escapeHtml(r.title)}</p>
          ${subtitle}
          ${qtyLine}
        </td>`
  }

  // One full table per mode so every variant keeps a clean column grid.
  const buildTable = (mode: "desktop" | "mobile" | "plain") => {
    const cols = mode === "desktop" ? 5 : 3

    let header: string
    if (mode === "desktop") {
      header = `<tr>${th("Item", { first: true, span: 2 })}${th("Qty", { right: true })}${th("Unit", { right: true })}${th("Amount", { right: true, last: true })}</tr>`
    } else if (mode === "mobile") {
      header = `<tr>${th("Item", { first: true, span: 2 })}${th("Amount", { right: true, last: true })}</tr>`
    } else {
      header = `<tr>${th("Item", { first: true, span: 2 })}${th("Qty", { right: true, last: true })}</tr>`
    }

    const sep = `<tr><td colspan="${cols}" style="height:1px;line-height:1px;font-size:0;background:${COLORS.divider};">&nbsp;</td></tr>`

    const rowsHtml = opts.rows
      .map((r, i) => {
        let endCells: string
        if (mode === "desktop" && fmt) {
          endCells = `<td align="right" style="padding:14px 0 14px 8px;font-family:${FONT};font-size:13px;line-height:19px;color:${COLORS.dark};text-align:right;vertical-align:middle;">${qtyLabel(r)}</td>
          <td align="right" style="padding:14px 0 14px 8px;font-family:${FONT};font-size:13px;line-height:19px;color:${COLORS.muted};text-align:right;vertical-align:middle;white-space:nowrap;">${r.unit_price != null ? escapeHtml(fmt(r.unit_price)) : "-"}</td>
          <td align="right" style="padding:14px 16px 14px 8px;font-family:${FONT};font-size:13px;line-height:19px;font-weight:bold;color:${COLORS.dark};text-align:right;vertical-align:middle;white-space:nowrap;">${r.unit_price != null ? escapeHtml(fmt(r.unit_price * r.quantity)) : "-"}</td>`
        } else if (mode === "mobile" && fmt) {
          endCells = `<td align="right" style="padding:14px 16px 14px 8px;font-family:${FONT};font-size:13px;line-height:19px;font-weight:bold;color:${COLORS.dark};text-align:right;vertical-align:middle;white-space:nowrap;">${r.unit_price != null ? escapeHtml(fmt(r.unit_price * r.quantity)) : "-"}</td>`
        } else {
          endCells = `<td align="right" style="padding:14px 16px 14px 8px;font-family:${FONT};font-size:13px;line-height:19px;color:${COLORS.dark};text-align:right;vertical-align:middle;">${qtyLabel(r)}</td>`
        }
        return `
      ${i > 0 ? sep : ""}
      <tr>
        ${thumbCell(r)}
        ${itemCell(r, mode === "mobile")}
        ${endCells}
      </tr>`
      })
      .join("")

    let totalsHtml = ""
    if (opts.totals) {
      const grand = opts.totals.total
      const lines = opts.totals.lines
        .map((l, i) => {
          // A `strong` line closes a sub-group (e.g. "Total Before Tax"), so it
          // gets bold weight plus a hairline rule above it.
          const rule = l.strong
            ? `<tr><td colspan="${cols}" style="padding-top:8px;"><div style="height:1px;line-height:1px;font-size:0;background:${COLORS.divider};">&nbsp;</div></td></tr>`
            : ""
          const pt = i === 0 ? 16 : l.strong ? 8 : 6
          const weight = l.strong ? "font-weight:bold;" : ""
          return `${rule}
      <tr>
        <td colspan="${cols - 1}" style="padding:${pt}px 8px 0 16px;font-family:${FONT};font-size:13px;line-height:19px;${weight}color:${l.strong ? COLORS.dark : COLORS.muted};">${escapeHtml(l.label)}</td>
        <td align="right" style="padding:${pt}px 16px 0 8px;font-family:${FONT};font-size:13px;line-height:19px;${weight}color:${COLORS.dark};text-align:right;white-space:nowrap;">${escapeHtml(l.value)}</td>
      </tr>`
        })
        .join("")
      // Without a grand total the card just needs bottom padding, not a rule.
      const grandHtml = grand
        ? `
      <tr><td colspan="${cols}" style="padding-top:14px;"><div style="height:1px;line-height:1px;font-size:0;background:${COLORS.line};">&nbsp;</div></td></tr>
      <tr>
        <td colspan="${cols - 1}" style="padding:14px 8px 18px 16px;font-family:${FONT};font-size:12px;line-height:18px;font-weight:bold;letter-spacing:1.2px;text-transform:uppercase;color:${COLORS.muted};vertical-align:middle;">${escapeHtml(grand.label)}</td>
        <td align="right" style="padding:14px 16px 18px 8px;font-family:${FONT};font-size:18px;line-height:26px;font-weight:bold;color:${COLORS.dark};text-align:right;vertical-align:middle;white-space:nowrap;">${escapeHtml(grand.value)}</td>
      </tr>`
        : `<tr><td colspan="${cols}" style="height:18px;line-height:18px;font-size:0;">&nbsp;</td></tr>`
      totalsHtml = `
      <tr><td colspan="${cols}" style="padding-top:14px;"><div style="height:1px;line-height:1px;font-size:0;background:${COLORS.divider};">&nbsp;</div></td></tr>
      ${lines}
      ${grandHtml}`
    } else {
      // No totals — give the last product row breathing room to the card edge.
      totalsHtml = `<tr><td colspan="${cols}" style="height:4px;line-height:4px;font-size:0;">&nbsp;</td></tr>`
    }

    return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:16px;">
      <tr>
        <td bgcolor="${COLORS.panel}" style="border:1px solid ${COLORS.line};border-radius:10px;padding:0;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
            ${header}
            ${rowsHtml}
            ${totalsHtml}
          </table>
        </td>
      </tr>
    </table>`
  }

  if (!showPrices) {
    // 3-column ITEM/QTY table — flexes fine at every width, no swap needed.
    return buildTable("plain")
  }
  return `
    <div class="hide-sm">${buildTable("desktop")}</div>
    <div class="show-sm" style="display:none;">${buildTable("mobile")}</div>`
}

/** "What happens next" checklist box (✓ bullet list). */
export function checklist(title: string, items: string[]): string {
  const itemsHtml = items
    .map(
      (item, i) => `
      <tr>
        <td width="20" style="padding-top:${i === 0 ? 14 : 10}px;font-family:${FONT};font-size:13px;line-height:20px;font-weight:bold;color:${COLORS.dark};vertical-align:top;">✓</td>
        <td style="padding-top:${i === 0 ? 14 : 10}px;font-family:${FONT};font-size:13px;line-height:20px;color:${COLORS.dark};vertical-align:top;">${escapeHtml(item)}</td>
      </tr>`
    )
    .join("")

  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-top:16px;">
      <tr>
        <td bgcolor="${COLORS.boxAlt}" style="border:1px solid ${COLORS.line};border-radius:10px;padding:21px 25px;">
          <p style="margin:0;font-family:${FONT};font-size:12px;line-height:18px;font-weight:bold;letter-spacing:1.2px;text-transform:uppercase;color:${COLORS.muted};">${escapeHtml(title)}</p>
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${itemsHtml}</table>
        </td>
      </tr>
    </table>`
}

export type CtaSpec = { label: string; url: string }

/** Primary (+ optional outline secondary) CTA button row. */
export function ctaButtons(
  primary: CtaSpec,
  secondary?: CtaSpec | null,
  center = false
): string {
  const primaryBtn = `
    <td bgcolor="${COLORS.dark}" style="border-radius:8px;">
      <a href="${escapeAttr(primary.url)}" style="display:inline-block;padding:13px 32px;font-family:${FONT};font-size:14px;line-height:21px;letter-spacing:0.28px;color:${COLORS.onDark};text-decoration:none;">${escapeHtml(primary.label)}</a>
    </td>`

  const secondaryBtn = secondary
    ? `
    <td width="12" style="width:12px;font-size:0;line-height:0;">&nbsp;</td>
    <td style="border:1px solid ${COLORS.line};border-radius:8px;">
      <a href="${escapeAttr(secondary.url)}" style="display:inline-block;padding:13px 32px;font-family:${FONT};font-size:14px;line-height:21px;letter-spacing:0.28px;color:${COLORS.dark};text-decoration:none;">${escapeHtml(secondary.label)}</a>
    </td>`
    : ""

  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" ${center ? 'align="center" style="margin:32px auto 0 auto;"' : 'style="margin-top:32px;"'}>
      <tr>${primaryBtn}${secondaryBtn}</tr>
    </table>`
}

/** "Have a question? Reply to this email…" closing line. */
export function contactLine(center = false): string {
  const support = supportEmail()
  return `
    <p style="margin:32px 0 0 0;font-family:${FONT};font-size:13px;line-height:21px;color:${COLORS.muted};${center ? "text-align:center;" : ""}">
      ${center ? "Need help? Contact us at" : "Have a question? Reply to this email or reach us at"}
      <a href="mailto:${escapeAttr(support)}" style="color:${COLORS.lavender};text-decoration:none;">${escapeHtml(support)}</a>
      <br>Call or WhatsApp:
      <a href="tel:${SUPPORT_PHONE}" style="color:${COLORS.lavender};text-decoration:none;">${SUPPORT_PHONE_DISPLAY}</a>
    </p>`
}

export const ORDER_STAGES = [
  "Order Confirmed",
  "In Production",
  "Ready for Delivery",
  "Out for Delivery",
  "Delivered",
] as const

/** Customer self-pickup (2026-09-22): no courier leg, so four steps. */
export const PICKUP_ORDER_STAGES = [
  "Order Confirmed",
  "In Production",
  "Ready for Pickup",
  "Collected",
] as const

/**
 * Order progress tracker (5 steps for delivery, 4 for pickup — pass
 * `PICKUP_ORDER_STAGES`). `activeStep` is 1-based. A connector line runs
 * through the circles: done = dark circle with ✓, active = dark circle with a
 * white dot, upcoming = grey outlined circle. Omitted entirely for cancelled
 * orders (matches Figma).
 */
export function progressTracker(
  activeStep: number,
  stages: readonly string[] = ORDER_STAGES
): string {
  const last = stages.length
  const cellWidth = `${Math.floor(100 / last)}%`

  const connector = (color: string) =>
    `<td style="vertical-align:middle;"><div style="height:2px;line-height:2px;font-size:0;background:${color};">&nbsp;</div></td>`

  const cells = stages.map((label, i) => {
    const step = i + 1
    const done = step < activeStep
    const active = step === activeStep
    // Connector segments: reached steps are joined by a dark line.
    const leftColor = i === 0 ? "transparent" : step <= activeStep ? COLORS.dark : COLORS.line
    const rightColor = step === last ? "transparent" : step < activeStep ? COLORS.dark : COLORS.line

    let circle: string
    if (done) {
      circle = `<td align="center" bgcolor="${COLORS.dark}" width="26" height="26" style="width:26px;height:26px;border-radius:13px;font-family:${FONT};font-size:12px;line-height:26px;font-weight:bold;color:${COLORS.onDark};text-align:center;">✓</td>`
    } else if (active) {
      // Inner white dot centered via margins: (26 − 8) / 2 = 9px.
      circle = `<td align="center" bgcolor="${COLORS.dark}" width="26" height="26" style="width:26px;height:26px;border-radius:13px;"><div style="width:8px;height:8px;border-radius:4px;background:${COLORS.onDark};margin:9px auto;font-size:0;line-height:0;"></div></td>`
    } else {
      // 22px box + 2px border = 26px outer, same size as the filled circles.
      circle = `<td align="center" width="22" height="22" style="width:22px;height:22px;border:2px solid ${COLORS.line};border-radius:13px;font-size:0;line-height:22px;">&nbsp;</td>`
    }

    const labelColor = done || active ? COLORS.dark : COLORS.line
    const labelWeight = active ? "bold" : "normal"

    return `
      <td width="${cellWidth}" align="center" style="vertical-align:top;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
          <tr>${connector(leftColor)}${circle}${connector(rightColor)}</tr>
        </table>
        <p style="margin:10px 0 0 0;font-family:${FONT};font-size:12px;line-height:16px;font-weight:${labelWeight};color:${labelColor};text-align:center;">${escapeHtml(label)}</p>
      </td>`
  }).join("")

  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin-bottom:28px;">
      <tr>${cells}</tr>
    </table>`
}

/* ──────────────────────────── business hours ──────────────────────────── */

/**
 * The footer's hours are the admin's Settings → Business Hours, swapped in by
 * `EmailModuleService.send()` (see `../business-hours-source.ts`). The layout
 * itself prints the defaults between these markers, so anything that renders
 * an email without sending it still shows sensible hours.
 */
const HOURS_START = "<!--pg-business-hours-->"
const HOURS_END = "<!--/pg-business-hours-->"
const DEFAULT_HOURS_LINES = businessHoursLines(defaultBusinessHours())

function hoursHtml(lines: string[]): string {
  return lines.map(escapeHtml).join(" · ")
}

/** Replace the footer's default hours with `lines`. No-op when the markers
 *  are absent or there are no lines. */
export function withBusinessHours(html: string, lines: string[]): string {
  if (!lines.length) return html
  const start = html.indexOf(HOURS_START)
  const end = html.indexOf(HOURS_END, start + HOURS_START.length)
  if (start < 0 || end < 0) return html
  return (
    html.slice(0, start + HOURS_START.length) + hoursHtml(lines) + html.slice(end)
  )
}

/* ───────────────────────────── layout shell ───────────────────────────── */

export function renderBrandedEmail(opts: BrandedEmailOptions): string {
  const site = opts.siteUrl || siteUrl()
  const logoUrl = process.env.EMAIL_LOGO_URL || `${site}/logo.png`
  const support = supportEmail()
  const preheader = opts.preheader || ""
  const year = new Date().getFullYear()

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${escapeHtml(opts.title)}</title>
  <style>
    @media (max-width: 600px) {
      .container { width: 100% !important; }
      .px { padding-left: 20px !important; padding-right: 20px !important; }
      .py { padding-top: 28px !important; padding-bottom: 28px !important; }
      .stack { display: block !important; width: 100% !important; }
      .hide-sm { display: none !important; }
      .show-sm { display: block !important; }
    }
    body { margin:0; padding:0; background:${COLORS.bg}; }
  </style>
</head>
<body style="margin:0;padding:0;background:${COLORS.bg};font-family:${FONT};color:${COLORS.dark};">
  <div style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;color:${COLORS.bg};opacity:0;">
    ${escapeHtml(preheader)}
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLORS.bg}" style="background:${COLORS.bg};">
    <tr>
      <td align="center" style="padding:32px 16px 40px 16px;">
        <table role="presentation" class="container" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;">
          <!-- Header -->
          <tr>
            <td class="px" bgcolor="${COLORS.dark}" style="padding:28px 40px;border-radius:12px 12px 0 0;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" bgcolor="${COLORS.panel}" width="44" height="44" style="width:44px;height:44px;border-radius:10px;text-align:center;vertical-align:middle;">
                    <img src="${escapeAttr(logoUrl)}" alt="Packaging General" height="36" style="display:inline-block;height:36px;width:auto;border:0;outline:none;vertical-align:middle;">
                  </td>
                  <td width="14" style="width:14px;font-size:0;line-height:0;">&nbsp;</td>
                  <td style="vertical-align:middle;">
                    <p style="margin:0;font-family:${FONT};font-size:17px;line-height:20px;font-weight:bold;color:${COLORS.onDark};">Packaging General</p>
                    <p style="margin:3px 0 0 0;font-family:${FONT};font-size:11px;line-height:16px;letter-spacing:0.55px;color:${COLORS.line};">Digital-First Packaging</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- Accent bar -->
          <tr>
            <td bgcolor="${COLORS.lavender}" height="4" style="height:4px;line-height:4px;font-size:0;">&nbsp;</td>
          </tr>
          <!-- Body -->
          <tr>
            <td class="px py" bgcolor="${COLORS.panel}" style="padding:48px 40px;background:${COLORS.panel};">
              ${opts.bodyHtml}
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td class="px" bgcolor="${COLORS.dark}" align="center" style="padding:36px 40px;border-radius:0 0 12px 12px;text-align:center;">
              <p style="margin:0;font-family:${FONT};font-size:12px;line-height:19px;letter-spacing:0.6px;color:${COLORS.line};">
                West Africa's Digital-First Packaging Platform<br>for SMEs &amp; Growing Brands
              </p>
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:24px auto 0 auto;">
                <tr>
                  <td style="border:1px solid ${COLORS.lavender};border-radius:99px;">
                    <a href="mailto:${escapeAttr(support)}" style="display:inline-block;padding:10px 28px;font-family:${FONT};font-size:13px;line-height:20px;color:${COLORS.lavender};text-decoration:none;">💬 Contact Support</a>
                  </td>
                </tr>
              </table>
              <p style="margin:16px 0 0 0;font-family:${FONT};font-size:12px;line-height:19px;color:${COLORS.line};">
                Call <a href="tel:${SUPPORT_PHONE}" style="color:${COLORS.lavender};text-decoration:none;">${SUPPORT_PHONE_DISPLAY}</a><span style="color:rgba(122,117,117,0.4);">&nbsp;·&nbsp;</span><a href="${SUPPORT_WHATSAPP_URL}" style="color:${COLORS.lavender};text-decoration:none;">Chat on WhatsApp</a>
              </p>
              <div style="margin-top:28px;height:1px;line-height:1px;font-size:0;background:rgba(196,188,176,0.2);">&nbsp;</div>
              <p style="margin:24px 0 0 0;font-family:${FONT};font-size:11px;line-height:16px;letter-spacing:0.88px;text-transform:uppercase;color:${COLORS.line};">Business Hours</p>
              <p style="margin:4px 0 0 0;font-family:${FONT};font-size:12px;line-height:20px;color:${COLORS.muted};">${HOURS_START}${hoursHtml(DEFAULT_HOURS_LINES)}${HOURS_END}</p>
              <div style="margin-top:24px;height:1px;line-height:1px;font-size:0;background:rgba(196,188,176,0.2);">&nbsp;</div>
              <p style="margin:20px 0 0 0;font-family:${FONT};font-size:11px;line-height:16px;color:${COLORS.muted};">
                <a href="${escapeAttr(site)}/terms" style="color:${COLORS.muted};text-decoration:none;">Terms &amp; Conditions</a><span style="color:rgba(122,117,117,0.4);">&nbsp;·&nbsp;</span><a href="${escapeAttr(site)}/privacy" style="color:${COLORS.muted};text-decoration:none;">Privacy Policy</a>
              </p>
              <p style="margin:20px 0 0 0;font-family:${FONT};font-size:11px;line-height:16px;color:${COLORS.muted};">© ${year} Packaging General. Built for Africa.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

/* ───────────────────────────── plain text ───────────────────────────── */

export function renderPlainText(parts: {
  title: string
  body: string
  ctaLabel?: string
  ctaUrl?: string
  secondaryCtaLabel?: string
  secondaryCtaUrl?: string
  /** Storefront to link back to (the one the customer used); absent = primary. */
  siteUrl?: string | null
}): string {
  const lines = [
    parts.title.toUpperCase(),
    "─".repeat(Math.min(60, parts.title.length)),
    "",
    parts.body,
  ]
  if (parts.ctaLabel && parts.ctaUrl) {
    lines.push("", `${parts.ctaLabel}: ${parts.ctaUrl}`)
  }
  if (parts.secondaryCtaLabel && parts.secondaryCtaUrl) {
    lines.push(`${parts.secondaryCtaLabel}: ${parts.secondaryCtaUrl}`)
  }
  lines.push(
    "",
    "Packaging General · Accra, Ghana",
    `Call or WhatsApp: ${SUPPORT_PHONE_DISPLAY}`,
    "West Africa's Digital-First Packaging Platform for SMEs & Growing Brands",
    parts.siteUrl || siteUrl(),
  )
  return lines.join("\n")
}

export function escapeHtml(str: string): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export function escapeAttr(str: string): string {
  return escapeHtml(str)
}

export const BRAND_COLORS = COLORS
