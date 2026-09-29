import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../modules/email"
import type EmailModuleService from "../modules/email/service"
import { issueVerificationEmail } from "../utils/email-verification"
import { storefrontUrlFrom } from "../utils/frontend-url"

/**
 * New registered account → mark it unverified and send the verification link.
 * The welcome email moved to the email-verification confirm route — it now
 * greets an ACTIVATED account instead of arriving alongside the verify link.
 *
 * Accounts created before this feature have no `email_verified` metadata and
 * are grandfathered as verified (see utils/email-verification.ts).
 */
export default async function customerCreatedEmailHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const { data: customers } = await query.graph({
    entity: "customer",
    filters: { id: data.id },
    fields: ["id", "email", "first_name", "has_account", "metadata"],
  })

  const customer = customers?.[0]
  if (!customer || !customer.email) {
    logger.warn?.(`[customer-created-email] customer ${data.id} not found or has no email`)
    return
  }

  // Guests created during checkout also emit customer.created. Only registered
  // accounts need verification, not anonymous order customers.
  if (customer.has_account === false) {
    return
  }

  // Created already verified — Google sign-up (2026-09-29): Google refuses
  // unverified emails, so there is nothing to confirm. Welcome them now, the
  // way the confirm route welcomes a freshly verified account. Overwriting
  // the flag here would lock a Google customer behind a link they never need.
  if (customer.metadata?.email_verified === true) {
    const emailSvc = container.resolve<EmailModuleService>(EMAIL_MODULE)
    await emailSvc.sendAccountWelcome(
      customer.email,
      customer.first_name,
      storefrontUrlFrom(customer.metadata as Record<string, unknown>)
    )
    return
  }

  // Sets metadata.email_verified=false + token, then emails the link (logs a
  // warning instead when the email module is disabled).
  await issueVerificationEmail(container, {
    id: customer.id,
    email: customer.email,
    first_name: customer.first_name,
    metadata: (customer.metadata ?? null) as Record<string, unknown> | null,
  })
}

export const config: SubscriberConfig = {
  event: "customer.created",
}
