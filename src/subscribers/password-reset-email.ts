import {
  STOREFRONT_URL_KEY,
  resolveStorefrontUrl,
} from "../utils/frontend-url"
import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import type {
  IAuthModuleService,
  IUserModuleService,
} from "@medusajs/framework/types"
import { isStaffOnlyEmail } from "../api/utils/staff-only-identity-guard"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../modules/email"
import EmailModuleService from "../modules/email/service"
import { staffPasswordResetUrl } from "../utils/admin-url"

/**
 * Sends the password-reset email when Medusa emits `auth.password_reset`. The
 * event carries:
 *   entity_id   — the identifier (the email, for the emailpass provider)
 *   actor_type  — "customer" | "user" (admin staff) | custom
 *   token       — the short-lived reset JWT to embed in the link
 *
 * TWO audiences, two destinations:
 *
 * - `customer` → the storefront's `/reset-password`.
 * - `user`     → the admin portal's `/reset-password`.
 *
 * ⚠ WHY THE `user` BRANCH EXISTS: until 2026-08-10 this handler returned early
 * for every non-customer actor. Medusa still generated a perfectly valid reset
 * token for staff and emitted this event — it was simply thrown away, so a
 * staff member who forgot their password had no self-service route anywhere,
 * portal or dashboard. Same shape of bug as the invite email that was never
 * sent (see `invite-email.ts`).
 *
 * ⚠ `data.token` is a CREDENTIAL — anyone holding it can set that account's
 * password for the next 15 minutes. It is read here only to build the link and
 * must never be logged, at any level.
 *
 * ⚠ An admin-facing link must NEVER fall back to `FRONTEND_URL`. With
 * `ADMIN_URL` unset, the staff branch logs loudly and sends nothing rather than
 * mailing someone a storefront URL that cannot reset their admin password.
 */
export default async function passwordResetEmailHandler({
  event: { data },
  container,
}: SubscriberArgs<{
  entity_id: string
  actor_type: string
  token: string
  /** Whatever the reset request carried as `metadata` — the storefront
   *  sends `storefront_url` (the site the customer asked from). */
  metadata?: Record<string, unknown> | null
}>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const emailSvc = container.resolve<EmailModuleService>(EMAIL_MODULE)

  const isStaff = data.actor_type === "user"
  if (data.actor_type !== "customer" && !isStaff) {
    return
  }

  const email = data.entity_id
  if (!email) {
    logger.warn?.("[password-reset-email] event missing entity_id (email)")
    return
  }

  if (!emailSvc.isEnabled()) {
    // The token was still generated; without email nobody can receive it.
    // Surface loudly so a misconfigured SMTP setup is obvious in the logs.
    logger.warn?.(
      "[password-reset-email] email module not configured — reset link NOT delivered"
    )
    return
  }

  if (isStaff) {
    // ⚠⚠ THIS LOOKUP IS LOAD-BEARING, not just a greeting. Medusa issues a
    // `user` reset token for ANY address with an emailpass identity — the
    // identity is shared between customers and staff — and emits this event
    // without checking that a staff account exists behind it. Seen on prod
    // 2026-09-16: a storefront customer's address typed into the portal got a
    // staff reset link, the reset rewrote the CUSTOMER's storefront password,
    // and the follow-up staff sign-in stored an actor-less token that 401'd on
    // every screen. Only an address in the `user` table may receive this.
    //
    // Fails CLOSED: if the lookup itself errors we cannot tell staff from
    // customer, and mailing a customer a staff link is the bug this prevents.
    // The portal's "if an account exists" copy stays true either way.
    let firstName: string | null = null
    try {
      const userService = container.resolve<IUserModuleService>(Modules.USER)
      const [user] = await userService.listUsers({ email }, { take: 1 })
      if (!user) {
        logger.warn?.(
          `[password-reset-email] staff reset requested for ${email}, which holds no staff account — NOT delivered.`
        )
        return
      }
      firstName = user.first_name ?? null
    } catch (err) {
      logger.warn?.(
        `[password-reset-email] could not confirm ${email} is a staff account (${
          (err as Error)?.message ?? err
        }) — reset link NOT delivered.`
      )
      return
    }

    const resetUrl = staffPasswordResetUrl(process.env.ADMIN_URL, data.token)
    if (!resetUrl) {
      logger.warn?.(
        `[password-reset-email] ADMIN_URL is not set — staff reset link for ${email} NOT delivered. Set ADMIN_URL to the admin portal's base URL.`
      )
      return
    }

    await emailSvc.sendStaffPasswordReset({ email, resetUrl, firstName })
    return
  }

  // ⚠⚠ The mirror image of the staff check above (2026-10-06): an ADMIN's
  // address typed into the storefront's forgot-password form must not get a
  // customer link — its /update would rewrite the shared identity's password,
  // i.e. their admin password. The route guard
  // (api/utils/staff-only-identity-guard.ts) normally stops it first; this
  // fails CLOSED in case it didn't.
  try {
    const authModule = container.resolve<IAuthModuleService>(Modules.AUTH)
    if (await isStaffOnlyEmail(authModule, email)) {
      logger.warn?.(
        `[password-reset-email] customer reset requested for ${email}, which is an admin-only login — NOT delivered.`
      )
      return
    }
  } catch (err) {
    logger.warn?.(
      `[password-reset-email] could not confirm ${email} is a customer login (${
        (err as Error)?.message ?? err
      }) — reset link NOT delivered.`
    )
    return
  }

  // Best-effort name for a friendlier greeting; never blocks the email.
  let firstName: string | null = null
  let customerMetadata: Record<string, unknown> | null = null
  try {
    const { data: customers } = await query.graph({
      entity: "customer",
      filters: { email },
      fields: ["first_name", "metadata"],
    })
    firstName = customers?.[0]?.first_name ?? null
    customerMetadata =
      (customers?.[0]?.metadata as Record<string, unknown> | null) ?? null
  } catch {
    /* non-fatal — send without a name */
  }

  // The site the reset was requested from, else the one the account was made
  // on, else the primary. resolveStorefrontUrl only ever returns a
  // FRONTEND_URL storefront, so the metadata can't point the link elsewhere.
  const frontendUrl = resolveStorefrontUrl(
    data.metadata?.[STOREFRONT_URL_KEY] ?? customerMetadata?.[STOREFRONT_URL_KEY]
  )
  const resetUrl = `${frontendUrl}/reset-password?token=${encodeURIComponent(
    data.token
  )}&email=${encodeURIComponent(email)}`

  await emailSvc.sendPasswordReset({
    email,
    resetUrl,
    firstName,
    site_url: frontendUrl,
  })
}

export const config: SubscriberConfig = {
  event: "auth.password_reset",
}
