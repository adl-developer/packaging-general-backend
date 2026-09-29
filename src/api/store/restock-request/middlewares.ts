import {
  MiddlewareRoute,
  validateAndTransformBody,
} from "@medusajs/framework/http"
import { createRateLimiter } from "../../utils/rate-limit"
import { RestockRequestSchema } from "./validators"

/**
 * Public form, so throttled like the other anonymous emailers: the strict
 * bucket keys on the customer's email (all storefront traffic shares the
 * host's egress IP), the per-trusted-IP ceiling caps the whole storefront.
 */
const restockRequestRateLimit = createRateLimiter({
  name: "restock-request",
  windowMs: 15 * 60 * 1000,
  max: 5,
  maxPerTrusted: 100,
  key: (req) => {
    const email = (req.body as { email?: unknown } | undefined)?.email
    return typeof email === "string" ? email.trim().toLowerCase() : ""
  },
})

export const restockRequestMiddlewares: MiddlewareRoute[] = [
  {
    matcher: "/store/restock-request",
    method: "POST",
    middlewares: [
      restockRequestRateLimit,
      validateAndTransformBody(RestockRequestSchema),
    ],
  },
]
