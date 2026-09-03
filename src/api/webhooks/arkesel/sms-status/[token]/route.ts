import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SMS_MODULE } from "../../../../../modules/sms"
import type SmsModuleService from "../../../../../modules/sms/service"
import { parseArkeselCallback, tokenMatches } from "./callback"

/**
 * Arkesel SMS delivery-report webhook.
 *
 * Registered per message via `callback_url` in `SmsModuleService` (only when
 * `MEDUSA_BACKEND_URL` + `SMS_CALLBACK_SECRET` are set). Lives outside
 * `/store` and `/admin` on purpose: Arkesel sends no auth header and no
 * signature, and its docs require the URL to be exempt from authentication.
 * The secret path segment is the whole guard — a wrong or missing secret
 * 404s so the endpoint is indistinguishable from a non-existent route.
 *
 * Arkesel documents the report as query parameters; the body is merged in
 * defensively in case it POSTs them instead. Unknown ids answer 200 so the
 * provider does not retry reports for messages we never recorded (e.g. sent
 * from the Arkesel dashboard by hand).
 */
async function handle(req: MedusaRequest, res: MedusaResponse) {
  if (!tokenMatches(req.params.token, process.env.SMS_CALLBACK_SECRET)) {
    return res.status(404).json({ message: "Not found" })
  }

  const body =
    req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {}
  const parsed = parseArkeselCallback({ ...(req.query as Record<string, unknown>), ...body })
  if (!parsed) {
    return res.status(400).json({ message: "sms_id and status are required" })
  }

  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  const smsSvc = req.scope.resolve<SmsModuleService>(SMS_MODULE)
  const result = await smsSvc.recordDeliveryStatus({
    provider: "arkesel",
    providerId: parsed.smsId,
    status: parsed.status,
  })
  logger.info?.(`[sms:callback] arkesel ${parsed.smsId} → ${parsed.status} (${result})`)

  return res.status(200).json({ ok: true, result })
}

export const GET = handle
export const POST = handle
