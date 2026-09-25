import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { yangoCallbackTokenMatches } from "../../../../../utils/yango-callback"
import { processYangoCallback } from "./process"

/**
 * Yango claim-status webhook (2026-09-25).
 *
 * Registered per booking via `callback_properties.callback_url`
 * (utils/yango-callback.ts). Yango POSTs `?…&updated_ts=…&claim_id=…` on
 * every status change and expects a 200. Outside `/store` and `/admin` on
 * purpose: Yango sends no auth and no signature, so the secret path segment
 * is the whole guard, and a wrong one 404s like a missing route (same model
 * as the Arkesel SMS callback).
 *
 * Answers 200 at once, then does the work: Yango retries on slow or non-200
 * answers, and the 5-minute poller covers anything a failed run misses.
 */
async function handle(req: MedusaRequest, res: MedusaResponse) {
  if (!yangoCallbackTokenMatches(req.params.token)) {
    return res.status(404).json({ message: "Not found" })
  }
  const body =
    req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {}
  const params = { ...body, ...(req.query as Record<string, unknown>) }
  const claimId = typeof params.claim_id === "string" ? params.claim_id.trim() : ""
  if (!claimId) return res.status(400).json({ message: "claim_id is required" })

  res.status(200).json({ ok: true })

  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  processYangoCallback(req.scope, claimId)
    .then((outcome) =>
      logger.info?.(`[yango:callback] claim ${claimId} → ${outcome}`)
    )
    .catch((e: Error) =>
      logger.warn?.(`[yango:callback] claim ${claimId} failed: ${e.message} (poller will retry)`)
    )
}

export const GET = handle
export const POST = handle
