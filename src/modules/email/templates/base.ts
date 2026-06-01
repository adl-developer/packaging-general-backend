/**
 * Branded responsive email layout for Packaging General.
 *
 * Uses table-based markup + inline styles — required for broad email client
 * support (Outlook/Gmail/Apple Mail). Brand tokens kept in sync with the
 * storefront Tailwind theme: brand #3d3428, surface #fefdfb, bg #e8e5de,
 * line #c4bcb0, muted #7a7575, rust accent #964022.
 */

export type BrandedEmailOptions = {
  preheader?: string
  title: string
  bodyHtml: string
  ctaLabel?: string
  ctaUrl?: string
  footerNote?: string
  unsubscribeUrl?: string
}

const COLORS = {
  bg: "#e8e5de",
  panel: "#fefdfb",
  border: "#d8d0c4",
  textPrimary: "#3d3428",
  textBody: "#4a4031",
  textMuted: "#7a7575",
  textFaint: "#9b948c",
  accent: "#964022",
  brand: "#3d3428",
  onBrand: "#fefdfb",
}

export function renderBrandedEmail(opts: BrandedEmailOptions): string {
  const siteUrl = process.env.FRONTEND_URL || "https://www.packaginggeneral.com"
  const logoUrl = process.env.EMAIL_LOGO_URL || `${siteUrl}/logo.png`
  const preheader = opts.preheader || ""

  const cta =
    opts.ctaLabel && opts.ctaUrl
      ? `
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:32px 0 8px 0;">
          <tr>
            <td align="center" bgcolor="${COLORS.brand}" style="border-radius:14px;">
              <a href="${escapeAttr(opts.ctaUrl)}"
                 style="display:inline-block;padding:15px 34px;font-family:'Inter','Helvetica Neue',Arial,sans-serif;font-size:14px;font-weight:600;letter-spacing:0.02em;color:${COLORS.onBrand};text-decoration:none;">
                ${escapeHtml(opts.ctaLabel)}
              </a>
            </td>
          </tr>
        </table>`
      : ""

  const unsubscribe = opts.unsubscribeUrl
    ? `<p style="margin:14px 0 0 0;font-size:11px;line-height:1.6;color:${COLORS.textFaint};">
         Don't want these emails?
         <a href="${escapeAttr(opts.unsubscribeUrl)}" style="color:${COLORS.accent};text-decoration:underline;">Unsubscribe</a>.
       </p>`
    : ""

  const footerNote = opts.footerNote
    ? `<p style="margin:0 0 12px 0;font-size:12px;line-height:1.7;color:${COLORS.textMuted};">${opts.footerNote}</p>`
    : ""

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
      .h1 { font-size: 24px !important; line-height: 1.25 !important; }
      .h2 { font-size: 18px !important; }
      .stack { display:block !important; width:100% !important; }
    }
    a { color: ${COLORS.accent}; }
    body { margin:0; padding:0; background:${COLORS.bg}; }
  </style>
</head>
<body style="margin:0;padding:0;background:${COLORS.bg};font-family:'Inter','Helvetica Neue',Arial,sans-serif;color:${COLORS.textBody};">
  <div style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;color:${COLORS.bg};opacity:0;">
    ${escapeHtml(preheader)}
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLORS.bg}" style="background:${COLORS.bg};">
    <tr>
      <td align="center" style="padding:40px 16px;">
        <table role="presentation" class="container" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;background:${COLORS.panel};border:1px solid ${COLORS.border};border-radius:20px;overflow:hidden;">
          <!-- Header -->
          <tr>
            <td align="center" class="px py" style="padding:32px 40px 24px 40px;border-bottom:1px solid ${COLORS.border};">
              <a href="${escapeAttr(siteUrl)}" style="text-decoration:none;">
                <img src="${escapeAttr(logoUrl)}" alt="Packaging General" width="140" style="display:block;max-width:140px;height:auto;border:0;outline:none;">
              </a>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td class="px py" style="padding:40px 40px 32px 40px;">
              <h1 class="h1" style="margin:0 0 20px 0;font-family:'Inter','Helvetica Neue',Arial,sans-serif;font-size:28px;line-height:1.2;font-weight:600;color:${COLORS.textPrimary};letter-spacing:-0.01em;">
                ${escapeHtml(opts.title)}
              </h1>
              <div style="font-family:'Inter','Helvetica Neue',Arial,sans-serif;font-size:15px;line-height:1.7;color:${COLORS.textBody};">
                ${opts.bodyHtml}
              </div>
              ${cta}
            </td>
          </tr>
          <!-- Accent divider -->
          <tr>
            <td style="padding:0 40px;">
              <div style="height:2px;background:linear-gradient(90deg, transparent 0%, ${COLORS.accent} 50%, transparent 100%);opacity:0.5;"></div>
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td class="px" style="padding:24px 40px 32px 40px;text-align:center;">
              ${footerNote}
              <p style="margin:0 0 8px 0;font-size:12px;line-height:1.7;color:${COLORS.textMuted};">
                <strong style="color:${COLORS.textPrimary};letter-spacing:0.04em;">PACKAGING GENERAL</strong><br>
                Accra, Ghana
              </p>
              <p style="margin:0;font-size:11px;line-height:1.6;color:${COLORS.textFaint};">
                <a href="${escapeAttr(siteUrl)}" style="color:${COLORS.textMuted};text-decoration:none;">packaginggeneral.com</a>
                &nbsp;·&nbsp;
                <a href="${escapeAttr(siteUrl)}/terms" style="color:${COLORS.textMuted};text-decoration:none;">Terms</a>
                &nbsp;·&nbsp;
                <a href="${escapeAttr(siteUrl)}/privacy" style="color:${COLORS.textMuted};text-decoration:none;">Privacy</a>
              </p>
              ${unsubscribe}
              <p style="margin:14px 0 0 0;font-size:11px;line-height:1.6;color:${COLORS.textFaint};">
                © ${new Date().getFullYear()} Packaging General. All rights reserved.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

export function renderPlainText(parts: {
  title: string
  body: string
  ctaLabel?: string
  ctaUrl?: string
  unsubscribeUrl?: string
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
  lines.push(
    "",
    "—",
    "Packaging General · Accra, Ghana",
    process.env.FRONTEND_URL || "https://www.packaginggeneral.com",
  )
  if (parts.unsubscribeUrl) {
    lines.push("", `Unsubscribe: ${parts.unsubscribeUrl}`)
  }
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
