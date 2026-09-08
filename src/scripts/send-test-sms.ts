import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SMS_MODULE } from "../modules/sms"
import type SmsModuleService from "../modules/sms/service"

/**
 * Send ONE test SMS through the configured provider — the same path the
 * order subscribers use (adapter, sender ID, sandbox flag, sms_message row,
 * delivery callback when MEDUSA_BACKEND_URL + SMS_CALLBACK_SECRET are set).
 *
 *   npx medusa exec ./src/scripts/send-test-sms.ts -- to=0551307606
 *   npx medusa exec ./src/scripts/send-test-sms.ts -- to=233551307606 body="Hello from PG"
 *
 * Refuses to run without an explicit `to=` — there is no default recipient
 * to accidentally message. ⚠ `medusa exec` does not reliably forward args
 * (see backfill-product-images.ts), so they are read from BOTH `args` and
 * `process.argv`. A real (non-sandbox) send is billed by the provider.
 */
export default async function sendTestSms({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const sms = container.resolve<SmsModuleService>(SMS_MODULE)

  const kv = new Map<string, string>()
  for (const raw of [...(args ?? []), ...process.argv]) {
    const m = /^--?([a-z_]+)=(.+)$/i.exec(String(raw))
    if (m) kv.set(m[1].toLowerCase(), m[2])
  }
  const to = kv.get("to")
  if (!to) {
    logger.error("send-test-sms: pass the recipient, e.g. `-- to=0551307606`. Nothing sent.")
    return
  }
  const body =
    kv.get("body") ??
    `Packaging General test message (${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC). Reply STOP is not needed — this is a one-off.`

  logger.info(
    `send-test-sms: provider=${process.env.SMS_PROVIDER || "twilio (default)"} sender=${process.env.SMS_SENDER_ID || "PackGen (default)"} sandbox=${process.env.SMS_SANDBOX || "false"} enabled=${sms.isEnabled()}`
  )
  const result = await sms.send({ to, body, tag: "test" })
  if (result.sent) {
    logger.info(`send-test-sms: SENT to ${to}${result.id ? ` (provider id ${result.id})` : ""}`)
  } else {
    logger.error(
      `send-test-sms: NOT sent${result.skipped ? " (skipped)" : ""}${result.error ? ` — ${result.error}` : ""}`
    )
  }
}
