import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../modules/email"
import EmailModuleService from "../modules/email/service"

/**
 * Sends the storefront password-reset email when Medusa emits
 * `auth.password_reset`. The event carries:
 *   entity_id   — the identifier (the email, for the emailpass provider)
 *   actor_type  — "customer" | "user" (admin) | custom
 *   token       — the short-lived reset JWT to embed in the link
 *
 * Only customer resets are handled here; admin resets are out of scope for the
 * storefront. The reset URL points at the storefront's /reset-password page,
 * which calls auth.updateProvider with this token.
 */
export default async function passwordResetEmailHandler({
  event: { data },
  container,
}: SubscriberArgs<{ entity_id: string; actor_type: string; token: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const emailSvc = container.resolve<EmailModuleService>(EMAIL_MODULE)

  if (data.actor_type !== "customer") {
    return
  }

  const email = data.entity_id
  if (!email) {
    logger.warn?.("[password-reset-email] event missing entity_id (email)")
    return
  }

  if (!emailSvc.isEnabled()) {
    // The token was still generated; without email the customer can't receive
    // it. Surface loudly so a misconfigured SMTP setup is obvious in the logs.
    logger.warn?.(
      "[password-reset-email] email module not configured — reset link NOT delivered"
    )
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
