import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import type { IUserModuleService } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { PORTAL_ROLE_LABEL, resolveRole } from "../api/admin/pg/roles"
import { EMAIL_MODULE } from "../modules/email"
import EmailModuleService from "../modules/email/service"
import { inviteAcceptUrl } from "../utils/admin-url"

/**
 * Delivers the admin-portal invitation email.
 *
 * ⚠ WHY THIS EXISTS: nothing sent one before. `createInvitesWorkflow` creates
 * the invite row and emits `invite.created`, but neither Medusa core (its only
 * bundled subscriber, `configurable-notifications.js`, is hard-coded to
 * `order.created`) nor this project had a handler for it. So "Send Invite" in
 * the portal created a row whose token reached nobody, and the invitee could
 * never accept — a control that reported success and delivered nothing. Found
 * 2026-08-02 while adding invite revoke/resend; resend would have had exactly
 * the same defect.
 *
 * Handles BOTH `invite.created` and `invite.resent`. `emitEventStep` fans an
 * array payload out into one event per element (confirmed in
 * `@medusajs/core-flows/dist/common/steps/emit-event.js`), so `data` here is a
 * single `{ id }` in both cases, not an array.
 *
 * ⚠ The invite TOKEN is a credential — anyone holding it can create an admin
 * account. It is read here solely to build the accept URL and is never logged,
 * not even at debug level. Nothing in this file may print `invite.token` or
 * `acceptUrl`.
 *
 * Never throws: a failed email must not fail the workflow that emitted the
 * event (the invite itself is already created), so every failure is logged and
 * swallowed — same posture as the other email subscribers.
 */
export default async function inviteEmailHandler({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const resent = event.name === "invite.resent"

  try {
    const emailSvc = container.resolve<EmailModuleService>(EMAIL_MODULE)
    const userService = container.resolve<IUserModuleService>(Modules.USER)

    const [invite] = await userService.listInvites({ id: event.data.id }, { take: 1 })
    if (!invite?.email || !invite.token) {
      logger.warn?.(
        `[invite-email] invite ${event.data.id} not found (or has no email/token) — invitation NOT delivered`
      )
      return
    }

    if (!emailSvc.isEnabled()) {
      // The invite row exists and its token is valid; without email nobody can
      // receive it. Surface loudly — a silent skip here is what made this gap
      // invisible in the first place.
      logger.warn?.(
        `[invite-email] email module not configured — invitation to ${invite.email} NOT delivered. Resend it from the portal once SMTP is set.`
      )
      return
    }

    // `email: null` routes straight to metadata.role with the same validity
    // rules real users get — an invite must never be promoted by the
    // SUPER_ADMIN_EMAILS bootstrap, which applies to accounts, not invites.
    // Same call the users list route makes, so the label in this email always
    // matches the role shown beside the invite in the portal.
    const role = resolveRole(
      null,
      (invite.metadata as Record<string, unknown> | null) ?? null,
      []
    )

    // The standalone admin portal's own invite screen (`ADMIN_URL/invite`).
    // ⚠ NOT Medusa's `/app/invite` — see `utils/invite-accept-url.ts` for why
    // that changed and why an unset ADMIN_URL skips the send instead of
    // falling back to the backend URL.
    const acceptUrl = inviteAcceptUrl(process.env.ADMIN_URL, invite.token)
    if (!acceptUrl) {
      logger.warn?.(
        `[invite-email] ADMIN_URL is not set — invitation to ${invite.email} NOT delivered. Set ADMIN_URL to the admin portal's base URL and resend it from the portal.`
      )
      return
    }

    await emailSvc.sendUserInvite({
      email: invite.email,
      acceptUrl,
      roleLabel: PORTAL_ROLE_LABEL[role],
      expiresLabel: formatExpiry(invite.expires_at),
      resent,
    })
  } catch (err) {
    // Deliberately logs the EVENT id and the failure, never the token.
    logger.error?.(
      `[invite-email] failed to send invitation for invite ${event.data.id}`,
      err as Error
    )
  }
}

/** "09 Aug 2026", or null when the date is missing/unparseable — an invented
 *  deadline in an invitation email is worse than none. */
function formatExpiry(value: unknown): string | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(String(value))
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  })
}

export const config: SubscriberConfig = {
  event: ["invite.created", "invite.resent"],
}
