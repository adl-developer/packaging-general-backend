import {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import type Redis from "ioredis";
import { getRedis } from "./redis";

/**
 * Fixed-window rate limiting for public, unauthenticated routes.
 *
 * Counters live in Redis when REDIS_URL is configured — windows survive
 * deploys/restarts and are shared across instances if we ever scale out. When
 * Redis is absent or erroring we degrade to an in-process map (fail-open to
 * memory, never fail-shut).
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

/** In-memory window. Returns the block-expiry timestamp when over the cap. */
function hitMemory(
  key: string,
  windowMs: number,
  max: number,
  now: number
): number | null {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  bucket.count += 1;
  if (bucket.count > max) return bucket.resetAt;
  return null;
}

/** Redis window: INCR + PEXPIRE-on-first-hit. Throws on Redis failure. */
async function hitRedis(
  redis: Redis,
  key: string,
  windowMs: number,
  max: number,
  now: number
): Promise<number | null> {
  const results = await redis.multi().incr(key).pttl(key).exec();
  if (!results) throw new Error("redis multi aborted");
  const [incrErr, countRaw] = results[0];
  const [ttlErr, ttlRaw] = results[1];
  if (incrErr || ttlErr) throw incrErr ?? ttlErr;

  const count = Number(countRaw);
  let ttl = Number(ttlRaw);
  if (ttl < 0) {
    // First hit of a fresh window (or the expiry was lost) — (re)arm it.
    await redis.pexpire(key, windowMs);
    ttl = windowMs;
  }
  return count > max ? now + ttl : null;
}

export function createRateLimiter(opts: RateLimitOptions) {
  const maxPerTrusted = opts.maxPerTrusted ?? opts.max * 10;

  return async function rateLimit(
    req: MedusaRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ) {
    const now = Date.now();
    const ip = trustedIp(req);
    const actorKey = opts.key ? opts.key(req) : "";
    const ceilingKey = `rl:${opts.name}:t:${ip}`;
    const strictKey = `rl:${opts.name}:${ip}:${actorKey}`;

    let blockedUntil: number | null = null;
    const redis = getRedis();
    if (redis) {
      try {
        blockedUntil =
          (await hitRedis(redis, ceilingKey, opts.windowMs, maxPerTrusted, now)) ??
          (await hitRedis(redis, strictKey, opts.windowMs, opts.max, now));
      } catch {
        // Redis hiccup — degrade to the in-process window for this request
        // rather than failing shut (blocking everyone) or wide open.
        blockedUntil =
          hitMemory(ceilingKey, opts.windowMs, maxPerTrusted, now) ??
          hitMemory(strictKey, opts.windowMs, opts.max, now);
      }
    } else {
      // Opportunistic sweep so the shared map can't grow unbounded under churn.
      if (buckets.size > 10_000) {
        for (const [k, b] of buckets) {
          if (b.resetAt <= now) buckets.delete(k);
        }
      }
      blockedUntil =
        hitMemory(ceilingKey, opts.windowMs, maxPerTrusted, now) ??
        hitMemory(strictKey, opts.windowMs, opts.max, now);
    }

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
