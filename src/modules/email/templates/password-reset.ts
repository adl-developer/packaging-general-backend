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
 */
export function passwordResetEmail(opts: {
  email: string
  resetUrl: string
  firstName?: string | null
}) {
  const subject = "Reset your password"
  const preheader =
    "We received a request to reset your Packaging General password. This link expires in 30 minutes."

  const bodyHtml = `
    ${eyebrow(opts.firstName ? `Hello, ${opts.firstName}` : "Hello")}
    ${heading("Reset your password")}
    ${divider(20)}
    ${paragraph(
      `We received a request to reset the password for your Packaging General account. Click the button below to choose a new password. If you didn&#39;t make this request, you can safely ignore this email.`
    )}
    ${ctaButtons({ label: "Reset Password", url: opts.resetUrl })}
    ${infoBox(
      `This link expires in <strong style="color:#3d3428;">30 minutes</strong>. Never share this link with anyone.`
    )}
    ${contactLine()}`

  const bodyText =
    (opts.firstName ? `Hello, ${opts.firstName}.\n\n` : "") +
    "We received a request to reset the password for your Packaging General " +
    "account. Use the link below to choose a new password. If you didn't " +
    "make this request, you can safely ignore this email.\n\n" +
    "This link expires in 30 minutes. Never share this link with anyone."

  return {
    subject,
    html: renderBrandedEmail({
      preheader,
      title: subject,
      bodyHtml,
    }),
    text: renderPlainText({
      title: subject,
      body: bodyText,
      ctaLabel: "Reset Password",
      ctaUrl: opts.resetUrl,
    }),
  }
}
