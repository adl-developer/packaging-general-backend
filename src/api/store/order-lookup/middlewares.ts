import {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
  validateAndTransformBody,
  validateAndTransformQuery,
} from "@medusajs/framework/http";
import { z } from "zod";

/**
 * Guest order tracking lookup. Requires BOTH the order number and the email it
 * was placed with — the email acts as a shared secret so order numbers can't be
 * enumerated. A mismatch returns the same 404 as a missing order.
 */
export const OrderLookupSchema = z.object({
  order_number: z.string().min(1),
  email: z.string().email(),
});

export type OrderLookupSchema = z.infer<typeof OrderLookupSchema>;

/** Body for POST /store/order-lookup/email — same shared-secret pair. */
export const OrderInvoiceEmailSchema = z.object({
  order_number: z.string().min(1),
  email: z.string().email(),
});

export type OrderInvoiceEmailSchema = z.infer<typeof OrderInvoiceEmailSchema>;

/* ─── Rate limiting ───
 * These routes are public and unauthenticated, so throttle per client IP with
 * a fixed window. In-memory is fine: the backend runs as a single instance on
 * Render, and a restart simply resets the window (fail-open, never fail-shut).
 */
const WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const MAX_REQUESTS = 20; // per IP per window — generous for a human, hostile to scripts

const buckets = new Map<string, { count: number; resetAt: number }>();

function clientIp(req: MedusaRequest): string {
  // Render terminates TLS at its proxy — the real client is the first entry
  // of x-forwarded-for. Fall back to the socket address for local dev.
  const fwd = req.headers["x-forwarded-for"];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0]?.trim();
  return first || req.ip || req.socket?.remoteAddress || "unknown";
}

export function orderLookupRateLimit(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const now = Date.now();

  // Opportunistic sweep so the map can't grow unbounded under churn.
  if (buckets.size > 10_000) {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }

  const ip = clientIp(req);
  const bucket = buckets.get(ip);

  if (!bucket || bucket.resetAt <= now) {
    buckets.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return next();
  }

  bucket.count += 1;
  if (bucket.count > MAX_REQUESTS) {
    res.setHeader("Retry-After", String(Math.ceil((bucket.resetAt - now) / 1000)));
    return res.status(429).json({
      type: "rate_limit_error",
      message: "Too many lookups. Please wait a few minutes and try again.",
    });
  }

  return next();
}

export const orderLookupMiddlewares: MiddlewareRoute[] = [
  {
    matcher: "/store/order-lookup",
    method: "GET",
    middlewares: [
      orderLookupRateLimit,
      validateAndTransformQuery(OrderLookupSchema, {}),
    ],
  },
  {
    matcher: "/store/order-lookup/email",
    method: "POST",
    middlewares: [
      orderLookupRateLimit,
      validateAndTransformBody(OrderInvoiceEmailSchema),
    ],
  },
];
