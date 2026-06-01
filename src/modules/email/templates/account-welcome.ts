import { renderBrandedEmail, renderPlainText, escapeHtml, BRAND_COLORS } from "./base"

/** Sent when a customer creates an account on the storefront. */
export function accountWelcomeEmail(opts: {
  email: string
  firstName?: string | null
}) {
  const siteUrl = process.env.FRONTEND_URL || "https://www.packaginggeneral.com"
  const subject = "Your Packaging General account is ready"
  const preheader =
    "Welcome aboard — your account is set. Browse our packaging range and track your orders."

  const greeting = opts.firstName
    ? `Welcome, <strong style="color:${BRAND_COLORS.textPrimary};">${escapeHtml(opts.firstName)}</strong>.`
    : "Welcome aboard."

  const bodyHtml = `
    <p style="margin:0 0 16px 0;">${greeting}</p>
    <p style="margin:0 0 16px 0;">
      Your Packaging General account is active. You can now place orders, track
      deliveries, and check out faster with your saved details.
    </p>
    <p style="margin:0 0 16px 0;">
      From shipping cartons to custom mailer boxes, we supply quality packaging
      built for West African markets — with instant pricing in GH₵.
    </p>
    <p style="margin:0;color:${BRAND_COLORS.textMuted};font-size:14px;">
      If you didn't create this account, simply ignore this email and no
      account will remain active.
    </p>`

  const bodyText =
    (opts.firstName ? `Welcome, ${opts.firstName}.\n\n` : "Welcome aboard.\n\n") +
    "Your Packaging General account is active. You can now place orders, track " +
    "deliveries, and check out faster with your saved details.\n\n" +
    "From shipping cartons to custom mailer boxes, we supply quality packaging " +
    "built for West African markets — with instant pricing in GH₵.\n\n" +
    "If you didn't create this account, simply ignore this email.\n\n" +
    `Browse the catalogue: ${siteUrl}/products`

  return {
    subject,
    html: renderBrandedEmail({
      preheader,
      title: "Welcome to Packaging General",
      bodyHtml,
      ctaLabel: "Browse packaging",
      ctaUrl: `${siteUrl}/products`,
      footerNote: `This account is registered to <strong style="color:${BRAND_COLORS.textBody};">${escapeHtml(opts.email)}</strong>.`,
    }),
    text: renderPlainText({
      title: subject,
      body: bodyText,
      ctaLabel: "Browse packaging",
      ctaUrl: `${siteUrl}/products`,
    }),
  }
}
