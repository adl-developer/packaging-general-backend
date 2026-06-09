import {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";

/**
 * Fixed-window in-memory rate limiting for public, unauthenticated routes.
 * In-memory is correct here: the backend runs as a single instance on Render,
 * and a restart simply resets the window (fail-open, never fail-shut).
 *
 * Two layers per limiter:
 *  - STRICT bucket: `trustedIp + key(req)` (e.g. + email, + order number) —
 *    per-actor fairness. Storefront server actions all arrive from the
 *    storefront host's egress IP, so the request-derived key is what actually
 *    separates real users.
 *  - CEILING bucket: trustedIp alone, with a much higher cap — catches direct
 *    attackers who rotate the key field to evade the strict bucket.
 */

type RateLimitOptions = {
  /** Bucket namespace — also keeps limiters from colliding in the shared map. */
  name: string;
  windowMs: number;
  /** Max requests per window for the strict (ip+key) bucket. */
  max: number;
  /** Max requests per window for the per-IP ceiling bucket. Default max * 10. */
  maxPerTrusted?: number;
  /** Extracts the per-actor key (email, order number, …). Empty string is fine. */
  key?: (req: MedusaRequest) => string;
};

const buckets = new Map<string, { count: number; resetAt: number }>();

/**
 * The client IP as seen by OUR proxy. Render appends the real peer address as
 * the LAST entry of x-forwarded-for — earlier entries are client-supplied and
 * trivially spoofable, so they must never be used for rate limiting.
 */
export function trustedIp(req: MedusaRequest): string {
  const fwd = req.headers["x-forwarded-for"];
  const raw = Array.isArray(fwd) ? fwd.join(",") : (fwd ?? "");
  const hops = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return hops[hops.length - 1] || req.ip || req.socket?.remoteAddress || "unknown";
}

function hit(key: string, windowMs: number, max: number, now: number): number | null {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  bucket.count += 1;
  if (bucket.count > max) return bucket.resetAt;
  return null;
}

export function createRateLimiter(opts: RateLimitOptions) {
  const maxPerTrusted = opts.maxPerTrusted ?? opts.max * 10;

  return function rateLimit(
    req: MedusaRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ) {
    const now = Date.now();

    // Opportunistic sweep so the shared map can't grow unbounded under churn.
    if (buckets.size > 10_000) {
      for (const [k, b] of buckets) {
        if (b.resetAt <= now) buckets.delete(k);
      }
    }

    const ip = trustedIp(req);
    const actorKey = opts.key ? opts.key(req) : "";

    const blockedUntil =
      hit(`${opts.name}:t:${ip}`, opts.windowMs, maxPerTrusted, now) ??
      hit(`${opts.name}:${ip}:${actorKey}`, opts.windowMs, opts.max, now);

    if (blockedUntil != null) {
      res.setHeader("Retry-After", String(Math.ceil((blockedUntil - now) / 1000)));
      return res.status(429).json({
        type: "rate_limit_error",
        message: "Too many attempts. Please wait a few minutes and try again.",
      });
    }

    return next();
  };
}
