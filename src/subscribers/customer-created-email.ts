import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../modules/email"
import EmailModuleService from "../modules/email/service"

export default async function customerCreatedEmailHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const emailSvc = container.resolve<EmailModuleService>(EMAIL_MODULE)

  if (!emailSvc.isEnabled()) {
    logger.warn?.("[customer-created-email] email module not configured — skipping")
    return
  }

  const { data: customers } = await query.graph({
    entity: "customer",
    filters: { id: data.id },
    fields: ["id", "email", "first_name", "has_account"],
  })

  const customer = customers?.[0]
  if (!customer || !customer.email) {
    logger.warn?.(`[customer-created-email] customer ${data.id} not found or has no email`)
    return
  }

  // Guests created during checkout also emit customer.created. Only welcome
  // real registered accounts, not anonymous order customers.
  if (customer.has_account === false) {
    return
  }

  await emailSvc.sendAccountWelcome(customer.email, customer.first_name)
}

export const config: SubscriberConfig = {
  event: "customer.created",
}
