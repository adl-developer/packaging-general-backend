import {
  contactLine,
  ctaButtons,
  divider,
  eyebrow,
  heading,
  paragraph,
  renderBrandedEmail,
  renderPlainText,
  siteUrl,
} from "./base"

/**
 * Sent when a customer account becomes active.
 * Figma: Account Emails → "Welcome Email" (3385:1678).
 */
export function accountWelcomeEmail(opts: {
  email: string
  firstName?: string | null
  /** Storefront to link back to (the one the customer used); absent = primary. */
  site_url?: string | null
}) {
  const site = opts.site_url || siteUrl()
  const subject = "Welcome to Packaging General 🎉"
  const preheader =
    "You're all set! Place orders, track production and deliveries, download invoices, and reorder from one place."

  const bodyHtml = `
    ${eyebrow(opts.firstName ? `Hello, ${opts.firstName}` : "Hello")}
    ${heading("Welcome to Packaging General 🎉")}
    ${divider(20)}
    ${paragraph(
      `<strong>You&#39;re all set!</strong> Your account is now active. You can place packaging orders, track production and deliveries, download invoices, save delivery addresses, and reorder previous jobs, all from one place. We&#39;re excited to help your business grow.`
    )}
    ${ctaButtons(
      { label: "Start Your First Order", url: `${site}/products` },
      { label: "Browse Products", url: `${site}/products` }
    )}
    ${contactLine()}`

  const bodyText =
    (opts.firstName ? `Hello, ${opts.firstName}.\n\n` : "") +
    "You're all set! Your account is now active. You can place packaging " +
    "orders, track production and deliveries, download invoices, save " +
    "delivery addresses, and reorder previous jobs, all from one place. " +
    "We're excited to help your business grow."

  return {
    subject,
    html: renderBrandedEmail({
      siteUrl: site,
      preheader,
      title: subject,
      bodyHtml,
    }),
    text: renderPlainText({
      siteUrl: site,
      title: subject,
      body: bodyText,
      ctaLabel: "Start Your First Order",
      ctaUrl: `${site}/products`,
    }),
  }
}
