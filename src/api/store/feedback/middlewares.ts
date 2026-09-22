import {
  MiddlewareRoute,
  validateAndTransformBody,
} from "@medusajs/framework/http"
import { createRateLimiter } from "../../utils/rate-limit"
import { FeedbackBodySchema } from "./validators"

/**
 * Feedback submissions all arrive from the storefront host's egress IP (the
 * server action posts them), so the strict bucket keys on the reporter's own
 * IP as forwarded inside the captured context; the per-trusted-IP ceiling
 * caps the whole storefront's volume regardless.
 */
const feedbackRateLimit = createRateLimiter({
  name: "feedback",
  windowMs: 15 * 60 * 1000,
  max: 5,
  maxPerTrusted: 100,
  key: (req) => {
    const ctx = (req.body as { context?: { request?: { ip?: unknown } } } | undefined)
      ?.context
    const ip = ctx?.request?.ip
    return typeof ip === "string" ? ip.trim() : ""
  },
})

export const feedbackMiddlewares: MiddlewareRoute[] = [
  {
    matcher: "/store/feedback",
    method: "POST",
    middlewares: [feedbackRateLimit, validateAndTransformBody(FeedbackBodySchema)],
  },
]
