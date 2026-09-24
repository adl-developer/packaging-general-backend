import {
  contactLine,
  ctaButtons,
  divider,
  eyebrow,
  heading,
  infoBox,
  paragraph,
  renderBrandedEmail,
  renderPlainText,
} from "./base"

/**
 * Sent when a customer requests a password reset. The link carries a
 * short-lived reset token (validated by Medusa's auth module on submit).
 * Figma: Account Emails → "Reset Password" (3385:1857).
 *
 * ⚠ FIFTEEN minutes. This said "30 minutes" in both bodies until 2026-08-10,
 * which was simply wrong: `generateResetPasswordTokenWorkflow` hard-codes
 * `expiresIn: "15m"` and offers no way to change it. Customers clicking at
 * minute 20 got a dead link having been told they had time to spare. If the
 * upstream workflow ever becomes configurable, this number moves with it.
 */
export function passwordResetEmail(opts: {
  email: string
  resetUrl: string
  firstName?: string | null
  /** Storefront to link back to (the one the customer used); absent = primary. */
  site_url?: string | null
}) {
  const subject = "Reset your password"
  const preheader =
    "We received a request to reset your Packaging General password. This link expires in 15 minutes."

  const bodyHtml = `
    ${eyebrow(opts.firstName ? `Hello, ${opts.firstName}` : "Hello")}
    ${heading("Reset your password")}
    ${divider(20)}
    ${paragraph(
      `We received a request to reset the password for your Packaging General account. Click the button below to choose a new password. If you didn&#39;t make this request, you can safely ignore this email.`
    )}
    ${ctaButtons({ label: "Reset Password", url: opts.resetUrl })}
    ${infoBox(
      `This link expires in <strong style="color:#3d3428;">15 minutes</strong>. Never share this link with anyone.`
    )}
    ${contactLine()}`

  const bodyText =
    (opts.firstName ? `Hello, ${opts.firstName}.\n\n` : "") +
    "We received a request to reset the password for your Packaging General " +
    "account. Use the link below to choose a new password. If you didn't " +
    "make this request, you can safely ignore this email.\n\n" +
    "This link expires in 15 minutes. Never share this link with anyone."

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
      ctaLabel: "Reset Password",
      ctaUrl: opts.resetUrl,
    }),
  }
}
