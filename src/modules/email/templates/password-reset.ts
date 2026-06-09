import { renderBrandedEmail, renderPlainText, escapeHtml, BRAND_COLORS } from "./base"

/** Sent when a customer requests a password reset. The link carries a
 *  short-lived reset token (validated by Medusa's auth module on submit). */
export function passwordResetEmail(opts: {
  email: string
  resetUrl: string
  firstName?: string | null
}) {
  const subject = "Reset your Packaging General password"
  const preheader =
    "We received a request to reset your password. This link expires soon — if it wasn't you, you can ignore this email."

  const greeting = opts.firstName
    ? `Hi <strong style="color:${BRAND_COLORS.textPrimary};">${escapeHtml(opts.firstName)}</strong>,`
    : "Hi there,"

  const safeUrl = escapeHtml(opts.resetUrl)

  const bodyHtml = `
    <p style="margin:0 0 16px 0;">${greeting}</p>
    <p style="margin:0 0 16px 0;">
      We received a request to reset the password for your Packaging General
      account. Click the button below to choose a new password.
    </p>
    <p style="margin:0 0 16px 0;color:${BRAND_COLORS.textMuted};font-size:14px;">
      For your security, this link expires shortly and can only be used once.
    </p>
    <p style="margin:0;color:${BRAND_COLORS.textMuted};font-size:14px;">
      If you didn't request a password reset, you can safely ignore this email —
      your password won't change.
    </p>`

  const bodyText =
    (opts.firstName ? `Hi ${opts.firstName},\n\n` : "Hi there,\n\n") +
    "We received a request to reset the password for your Packaging General " +
    "account. Use the link below to choose a new password.\n\n" +
    "For your security, this link expires shortly and can only be used once.\n\n" +
    "If you didn't request a password reset, you can safely ignore this email — " +
    "your password won't change.\n\n" +
    `Reset your password: ${opts.resetUrl}`

  return {
    subject,
    html: renderBrandedEmail({
      preheader,
      title: "Reset your password",
      bodyHtml,
      ctaLabel: "Reset password",
      ctaUrl: opts.resetUrl,
      footerNote: `This request was made for <strong style="color:${BRAND_COLORS.textBody};">${escapeHtml(opts.email)}</strong>. If the button doesn't work, copy and paste this link into your browser:<br /><span style="color:${BRAND_COLORS.textMuted};word-break:break-all;">${safeUrl}</span>`,
    }),
    text: renderPlainText({
      title: subject,
      body: bodyText,
      ctaLabel: "Reset password",
      ctaUrl: opts.resetUrl,
    }),
  }
}
