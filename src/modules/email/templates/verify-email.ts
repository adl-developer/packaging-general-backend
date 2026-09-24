import {
  contactLine,
  ctaButtons,
  divider,
  escapeHtml,
  eyebrow,
  heading,
  iconCircle,
  infoBox,
  paragraph,
  renderBrandedEmail,
  renderPlainText,
} from "./base"

/**
 * Sent immediately after account registration — the link activates the
 * account. Figma: Account Emails → "Verify Email" (3385:1489).
 *
 * NOTE: there is no email-verification flow wired in the storefront/auth yet;
 * this template + EmailModuleService.sendEmailVerification are ready for when
 * that flow lands.
 */
export function verifyEmailEmail(opts: {
  email: string
  verifyUrl: string
  firstName?: string | null
  /** Storefront to link back to (the one the customer used); absent = primary. */
  site_url?: string | null
}) {
  const subject = "Verify your Packaging General account"
  const preheader =
    "Please verify your email address to activate your account. This link expires in 24 hours."

  const hi = opts.firstName ? `Hi ${escapeHtml(opts.firstName)}, thanks` : "Thanks"

  const bodyHtml = `
    ${iconCircle("✉️")}
    <div style="margin-top:28px;">${eyebrow("Welcome aboard", true)}</div>
    ${heading("Verify your email address", true)}
    ${paragraph(
      `${hi} for signing up for Packaging General. Please verify your email address to activate your account and start placing and tracking orders.`,
      { center: true, muted: true, marginTop: 16 }
    )}
    ${divider(32)}
    ${ctaButtons({ label: "Verify My Email", url: opts.verifyUrl }, null, true)}
    ${infoBox(
      `This link expires in <strong style="color:#3d3428;">24 hours</strong>. If you didn&#39;t create an account, you can safely ignore this email.`
    )}
    ${contactLine(true)}`

  const bodyText =
    (opts.firstName ? `Hi ${opts.firstName}, thanks` : "Thanks") +
    " for signing up for Packaging General. Please verify your email address " +
    "to activate your account and start placing and tracking orders.\n\n" +
    "This link expires in 24 hours. If you didn't create an account, you can " +
    "safely ignore this email."

  return {
    subject,
    html: renderBrandedEmail({
      siteUrl: opts.site_url,
      preheader,
      title: subject,
      bodyHtml,
    }),
    text: renderPlainText({
      siteUrl: opts.site_url,
      title: subject,
      body: bodyText,
      ctaLabel: "Verify My Email",
      ctaUrl: opts.verifyUrl,
    }),
  }
}
