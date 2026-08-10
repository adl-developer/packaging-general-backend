import {
  contactLine,
  ctaButtons,
  divider,
  escapeHtml,
  eyebrow,
  heading,
  infoBox,
  paragraph,
  renderBrandedEmail,
  renderPlainText,
} from "./base"

/**
 * Sent when a STAFF member requests a password reset — `auth.password_reset`
 * with `actor_type: "user"`.
 *
 * Separate from `password-reset.ts` (the customer one) because the audience and
 * the destination differ: this link opens the admin portal, and the copy has to
 * carry a warning that resetting an admin password is worth reporting if it
 * wasn't you. Sharing one template would mean a shopper's email talking about
 * admin access.
 *
 * ⚠ `resetUrl` embeds the reset TOKEN — anyone holding it can set this
 * account's password for the next 15 minutes. Never log it. The email is the
 * only place it legitimately appears.
 *
 * ⚠ FIFTEEN minutes, not thirty. `generateResetPasswordTokenWorkflow` hard-codes
 * `expiresIn: "15m"` and exposes no option to change it. Any copy here must
 * match that number — the customer template claimed 30 for months, which meant
 * a link clicked at minute 20 died with no explanation.
 */
export function staffPasswordResetEmail(opts: {
  email: string
  resetUrl: string
  firstName?: string | null
}) {
  const subject = "Reset your Packaging General admin password"
  const preheader =
    "A password reset was requested for your admin account. This link expires in 15 minutes."

  // `paragraph`/`infoBox` take PRE-ESCAPED html so they can carry <strong>.
  const email = escapeHtml(opts.email)
  const firstName = opts.firstName ? escapeHtml(opts.firstName) : null

  const bodyHtml = `
    ${eyebrow(firstName ? `Hello, ${firstName}` : "Hello")}
    ${heading("Reset your admin password")}
    ${divider(20)}
    ${paragraph(
      `A password reset was requested for the Packaging General admin account <strong style="color:#3d3428;">${email}</strong>. Use the button below to choose a new password.`
    )}
    ${ctaButtons({ label: "Choose a new password", url: opts.resetUrl })}
    ${infoBox(
      `This link expires in <strong style="color:#3d3428;">15 minutes</strong> and can be used once. If you didn&#39;t request it, your password has not changed and nothing else is needed — but tell whoever administers the portal, since this address has admin access.`
    )}
    ${contactLine()}`

  const bodyText =
    (opts.firstName ? `Hello, ${opts.firstName}.\n\n` : "") +
    `A password reset was requested for the Packaging General admin account ${opts.email}. ` +
    "Use the link below to choose a new password.\n\n" +
    "This link expires in 15 minutes and can be used once. If you didn't " +
    "request it, your password has not changed and nothing else is needed — " +
    "but tell whoever administers the portal, since this address has admin access."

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
      ctaLabel: "Choose a new password",
      ctaUrl: opts.resetUrl,
    }),
  }
}
