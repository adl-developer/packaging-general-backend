import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import type { IUserModuleService } from "@medusajs/framework/types"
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
}: SubscriberArgs<{ entity_id: string; actor_type: string; token: string }>) {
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
    const resetUrl = staffPasswordResetUrl(process.env.ADMIN_URL, data.token)
    if (!resetUrl) {
      logger.warn?.(
        `[password-reset-email] ADMIN_URL is not set — staff reset link for ${email} NOT delivered. Set ADMIN_URL to the admin portal's base URL.`
      )
      return
    }

    // Best-effort name, same as the customer path: a greeting is never worth
    // failing the email over.
    let firstName: string | null = null
    try {
      const userService = container.resolve<IUserModuleService>(Modules.USER)
      const [user] = await userService.listUsers({ email }, { take: 1 })
      firstName = user?.first_name ?? null
    } catch {
      /* non-fatal — send without a name */
    }

    await emailSvc.sendStaffPasswordReset({ email, resetUrl, firstName })
    return
  }

  // Best-effort name for a friendlier greeting; never blocks the email.
  let firstName: string | null = null
  try {
    const { data: customers } = await query.graph({
      entity: "customer",
      filters: { email },
      fields: ["first_name"],
    })
    firstName = customers?.[0]?.first_name ?? null
  } catch {
    /* non-fatal — send without a name */
  }

  const frontendUrl = (
    process.env.FRONTEND_URL || "https://www.packaginggeneral.com"
  ).replace(/\/+$/, "")
  const resetUrl = `${frontendUrl}/reset-password?token=${encodeURIComponent(
    data.token
  )}&email=${encodeURIComponent(email)}`

  await emailSvc.sendPasswordReset({ email, resetUrl, firstName })
}

export const config: SubscriberConfig = {
  event: "auth.password_reset",
}
