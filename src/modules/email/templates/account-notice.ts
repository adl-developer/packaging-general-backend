import {
  contactLine,
  ctaButtons,
  divider,
  escapeHtml,
  eyebrow,
  heading,
  paragraph,
  renderBrandedEmail,
  renderPlainText,
  siteUrl,
  supportEmail,
} from "./base"

/**
 * Account security notices sharing one layout (greeting → heading → divider →
 * body → dual CTA → contact line). Figma: Account Emails → "Password Update"
 * (3385:2043), "Email Address Update" (3385:2227), "Account Deleted"
 * (3385:2411).
 *
 * NOTE: none of these have an event trigger yet (no password-changed event,
 * no email-change or account-deletion flow) — templates + service helpers are
 * ready for when those flows land.
 */

export type AccountNoticeType =
  | "password_changed"
  | "email_changed"
  | "account_deleted"

export type AccountNoticeOptions = {
  /** Storefront to link back to (the one the customer used); absent = primary. */
  site_url?: string | null
  type: AccountNoticeType
  email: string
  firstName?: string | null
  /** Required for "email_changed" — the address the account now uses. */
  newEmail?: string
}

export function accountNoticeEmail(opts: AccountNoticeOptions) {
  const site = opts.site_url || siteUrl()
  const support = supportEmail()
  const dashboardUrl = `${site}/account/orders`
  const supportCta = { label: "Contact Support", url: `mailto:${support}` }

  let subject: string
  let title: string
  let bodyHtml: string
  let bodyText: string
  let primary: { label: string; url: string }

  switch (opts.type) {
    case "password_changed":
      subject = "Your password has been updated"
      title = "Your password has been updated"
      bodyHtml =
        "Your password has been successfully changed. If you made this change, no further action is required. If you don&#39;t recognize this activity, please contact us immediately to secure your account."
      bodyText =
        "Your password has been successfully changed. If you made this change, " +
        "no further action is required. If you don't recognize this activity, " +
        "please contact us immediately to secure your account."
      primary = { label: "Go to Dashboard", url: dashboardUrl }
      break
    case "email_changed":
      subject = "Your email address has been updated"
      title = "Your email address has been updated"
      bodyHtml =
        `Your Packaging General account email has been successfully changed to ` +
        `<strong>${escapeHtml(opts.newEmail || opts.email)}</strong>. If you made this change, no further ` +
        `action is required. If you didn&#39;t authorize this update, please contact us immediately.`
      bodyText =
        `Your Packaging General account email has been successfully changed to ` +
        `${opts.newEmail || opts.email}. If you made this change, no further ` +
        `action is required. If you didn't authorize this update, please ` +
        `contact us immediately.`
      primary = { label: "Go to Dashboard", url: dashboardUrl }
      break
    case "account_deleted":
      subject = "Your account has been deleted"
      title = "Your account has been deleted"
      bodyHtml =
        "Your Packaging General account has been permanently deleted as requested. We&#39;re sorry to see you go and appreciate the opportunity to have served your business. If this deletion was made in error, please contact us as soon as possible."
      bodyText =
        "Your Packaging General account has been permanently deleted as " +
        "requested. We're sorry to see you go and appreciate the opportunity " +
        "to have served your business. If this deletion was made in error, " +
        "please contact us as soon as possible."
      primary = { label: "Visit Packaging General", url: site }
      break
  }

  const html = renderBrandedEmail({
    siteUrl: site,
    preheader: bodyText.slice(0, 140),
    title: subject,
    bodyHtml: `
      ${eyebrow(opts.firstName ? `Hello, ${opts.firstName}` : "Hello")}
      ${heading(title)}
      ${divider(20)}
      ${paragraph(bodyHtml)}
      ${ctaButtons(primary, supportCta)}
      ${contactLine()}`,
  })

  const text = renderPlainText({
    siteUrl: site,
    title: subject,
    body: (opts.firstName ? `Hello, ${opts.firstName}.\n\n` : "") + bodyText,
    ctaLabel: primary.label,
    ctaUrl: primary.url,
    secondaryCtaLabel: "Contact Support",
    secondaryCtaUrl: `mailto:${support}`,
  })

  return { subject, html, text }
}
