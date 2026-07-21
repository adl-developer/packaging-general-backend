import {
  authenticate,
  MiddlewareRoute,
  validateAndTransformBody,
  validateAndTransformQuery,
} from "@medusajs/framework/http";
import { z } from "zod";
import { createRateLimiter } from "../../utils/rate-limit";

/**
 * Guest order tracking lookup. Two credential shapes:
 *   • t — the opaque HMAC tracking token from emailed/SMS links (no PII in
 *     the URL; see utils/order-tracking-token.ts), or
 *   • order_number + email — the manual form; the email acts as a shared
 *     secret so order numbers can't be enumerated.
 * A miss on either shape returns the same generic 404.
 */
export const OrderLookupSchema = z.object({
  t: z.string().min(1).optional(),
  order_number: z.string().min(1).optional(),
  email: z.string().email().optional(),
});

export type OrderLookupSchema = z.infer<typeof OrderLookupSchema>;

/** Body for POST /store/order-lookup/email — same shared-secret pair. */
export const OrderInvoiceEmailSchema = z.object({
  order_number: z.string().min(1),
  email: z.string().email(),
});

export type OrderInvoiceEmailSchema = z.infer<typeof OrderInvoiceEmailSchema>;

/** Body for POST /store/order-lookup/notification-preferences — same
 *  shared-secret pair, plus the two channel toggles to persist. */
export const OrderNotificationPreferencesSchema = z.object({
  order_number: z.string().min(1),
  email: z.string().email(),
  notify_email: z.boolean(),
  notify_sms: z.boolean(),
});

export type OrderNotificationPreferencesSchema = z.infer<
  typeof OrderNotificationPreferencesSchema
>;

/** Body for POST /store/order-lookup/claim — same shared-secret pair; the
 *  route additionally requires a customer bearer token (see route file). */
export const OrderClaimSchema = z.object({
  order_number: z.string().min(1),
  email: z.string().email(),
});

export type OrderClaimSchema = z.infer<typeof OrderClaimSchema>;

/**
 * Strict bucket keys on the order number (per trusted IP), so different
 * storefront users — who all arrive from the storefront host's egress IP —
 * don't share one bucket, while guessing emails against a single order is
 * still tightly capped. The per-IP ceiling catches order_number rotation.
 */
const lookupRateLimit = createRateLimiter({
  name: "order-lookup",
  windowMs: 5 * 60 * 1000,
  max: 20,
  maxPerTrusted: 200,
  key: (req) => {
    const fromQuery = req.query?.order_number ?? req.query?.t;
    const fromBody = (req.body as { order_number?: unknown } | undefined)
      ?.order_number;
    const value = fromQuery ?? fromBody;
    return typeof value === "string" ? value.trim().toUpperCase() : "";
  },
});

export const orderLookupMiddlewares: MiddlewareRoute[] = [
  {
    matcher: "/store/order-lookup",
    method: "GET",
    middlewares: [
      lookupRateLimit,
      validateAndTransformQuery(OrderLookupSchema, {}),
    ],
  },
  {
    matcher: "/store/order-lookup/email",
    method: "POST",
    middlewares: [
      lookupRateLimit,
      validateAndTransformBody(OrderInvoiceEmailSchema),
    ],
  },
  {
    matcher: "/store/order-lookup/notification-preferences",
    method: "POST",
    middlewares: [
      lookupRateLimit,
      validateAndTransformBody(OrderNotificationPreferencesSchema),
    ],
  },
  {
    matcher: "/store/order-lookup/claim",
    method: "POST",
    middlewares: [
      lookupRateLimit,
      authenticate("customer", ["bearer"]),
      validateAndTransformBody(OrderClaimSchema),
    ],
  },
];
