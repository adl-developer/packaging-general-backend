import { model } from "@medusajs/framework/utils"

/**
 * One row per transactional message handed to a gateway (SMS or WhatsApp).
 *
 * Written by `SmsModuleService.send` / `sendTemplated` right after the
 * provider accepts the message, and updated by the provider's delivery
 * callback (Arkesel: `/webhooks/arkesel/sms-status/:token`). `status` starts
 * as "sent" (accepted by the gateway) and becomes the provider's own lower-
 * cased delivery status — Arkesel: delivered, submitted, queued,
 * not_delivered, expired, prohibited.
 *
 * `provider_id` is the gateway's message id (Arkesel UUID / Twilio SM… sid);
 * it is the only key a callback carries, hence the (provider, provider_id)
 * index. `order_id` is a plain text reference (no module link) so the admin
 * can list a customer's notifications per order.
 */
const SmsMessage = model
  .define("sms_message", {
    id: model.id({ prefix: "sms" }).primaryKey(),
    provider: model.text(),
    provider_id: model.text().nullable(),
    order_id: model.text().nullable(),
    tag: model.text().nullable(),
    recipient: model.text(),
    status: model.text(),
    delivered_at: model.dateTime().nullable(),
  })
  .indexes([{ on: ["provider", "provider_id"] }, { on: ["order_id"] }])

export default SmsMessage
