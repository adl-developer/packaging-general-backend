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
 * Sent to a colleague invited to the admin portal (`invite.created`), and
 * again when a super admin resends that invite (`invite.resent`).
 *
 * ⚠ `acceptUrl` embeds the invite TOKEN. Anyone holding that link can create
 * an admin account — it must never be logged, echoed in an API response, or
 * shown in the portal UI. The email is the only place it legitimately
 * appears, which is the whole point of this template existing.
 *
 * The link points at the standalone admin portal's own invite screen
 * (`${ADMIN_URL}/invite`). It used to point at Medusa's `/app/invite` — see
 * `utils/invite-accept-url.ts` for why that changed. The account being created
 * is still a Medusa user and signs into both; only the screen it is created on
 * belongs to the portal now.
 */
export function userInviteEmail(opts: {
  email: string
  acceptUrl: string
  /** Portal role label as the operator chose it, e.g. "Super Admin". */
  roleLabel: string
  /** Formatted expiry, e.g. "09 Aug 2026". Omitted when unknown rather than
   *  guessed — an invented deadline is worse than none. */
  expiresLabel?: string | null
  /** True when this is a resend, so the copy doesn't read as a first invite
   *  to someone who already has one sitting in their inbox. */
  resent?: boolean
}) {
  const subject = opts.resent
    ? "Your Packaging General admin invitation (resent)"
    : "You've been invited to the Packaging General admin"

  const preheader = opts.resent
    ? "Here is a fresh link to set up your Packaging General admin account."
    : "Set up your Packaging General admin account."

  // `paragraph`/`infoBox` take PRE-ESCAPED html (so they can carry <strong>),
  // so anything interpolated into them is escaped here. The email address in
  // particular is operator-supplied data, not a literal.
  const email = escapeHtml(opts.email)
  const roleLabel = escapeHtml(opts.roleLabel)

  const expiryHtml = opts.expiresLabel
    ? `This invitation expires on <strong style="color:#3d3428;">${escapeHtml(opts.expiresLabel)}</strong>. Never forward this link — anyone who opens it can create an admin account.`
    : `Never forward this link — anyone who opens it can create an admin account.`

  const bodyHtml = `
    ${eyebrow("Hello")}
    ${heading(opts.resent ? "Your invitation, resent" : "You've been invited")}
    ${divider(20)}
    ${paragraph(
      opts.resent
        ? `A new invitation link has been issued for <strong style="color:#3d3428;">${email}</strong> to join the Packaging General admin portal as <strong style="color:#3d3428;">${roleLabel}</strong>. Any earlier link has stopped working — use this one.`
        : `You have been invited to join the Packaging General admin portal as <strong style="color:#3d3428;">${roleLabel}</strong>. Use the button below to set your password and finish creating your account.`
    )}
    ${ctaButtons({ label: "Accept Invitation", url: opts.acceptUrl })}
    ${infoBox(expiryHtml)}
    ${contactLine()}`

  const bodyText =
    (opts.resent
      ? `A new invitation link has been issued for ${opts.email} to join the Packaging General admin portal as ${opts.roleLabel}. Any earlier link has stopped working — use this one.`
      : `You have been invited to join the Packaging General admin portal as ${opts.roleLabel}. Use the link below to set your password and finish creating your account.`) +
    "\n\n" +
    (opts.expiresLabel
      ? `This invitation expires on ${opts.expiresLabel}. `
      : "") +
    "Never forward this link — anyone who opens it can create an admin account."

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
      ctaLabel: "Accept Invitation",
      ctaUrl: opts.acceptUrl,
    }),
  }
}
