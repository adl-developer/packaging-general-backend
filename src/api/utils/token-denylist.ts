import { createHash } from "crypto";
import {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { getRedis } from "./redis";

/**
 * Revocation denylist for customer JWTs (logout = real revocation, not just a
 * dropped cookie). Entries live exactly as long as the token itself — once the
 * JWT has expired the signature check rejects it anyway, so the denylist never
 * grows past the set of tokens revoked within one JWT lifetime.
 *
 * Storage is Redis (survives deploys) mirrored by an in-process map so a Redis
 * outage still revokes on the instance that handled the logout. With no
 * REDIS_URL at all, the map alone bounds the leak window to min(jwt expiry,
 * process lifetime).
 */

const FALLBACK_TTL_MS = 24 * 60 * 60 * 1000; // matches jwtExpiresIn: "24h"

const memory = new Map<string, number>(); // key -> expiresAt

function denyKey(token: string): string {
  // Hash so the live JWT never sits in Redis/memory as a usable credential.
  return `auth:deny:${createHash("sha256").update(token).digest("hex")}`;
}

/** Remaining lifetime from the JWT's own exp claim (no signature check needed
 *  — we only use it to bound the denylist entry's TTL). */
function tokenTtlMs(token: string, now: number): number {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")
    ) as { exp?: unknown };
    if (typeof payload.exp === "number") {
      return Math.max(payload.exp * 1000 - now, 0);
    }
  } catch {
    /* not a parseable JWT — use the fallback window */
  }
  return FALLBACK_TTL_MS;
}

export async function revokeToken(token: string): Promise<void> {
  const now = Date.now();
  const ttl = tokenTtlMs(token, now);
  if (ttl <= 0) return; // already expired — nothing to revoke

  const key = denyKey(token);

  if (memory.size > 10_000) {
    for (const [k, exp] of memory) {
      if (exp <= now) memory.delete(k);
    }
  }
  memory.set(key, now + ttl);

  const redis = getRedis();
  if (redis) {
    try {
      await redis.set(key, "1", "PX", ttl);
    } catch (err) {
      console.warn(
        `[token-denylist] redis write failed — in-memory only: ${(err as Error).message}`
      );
    }
  }
}

export async function isTokenRevoked(token: string): Promise<boolean> {
  const key = denyKey(token);
  const now = Date.now();

  const expiresAt = memory.get(key);
  if (expiresAt !== undefined) {
    if (expiresAt > now) return true;
    memory.delete(key);
  }

  const redis = getRedis();
  if (redis) {
    try {
      return (await redis.exists(key)) === 1;
    } catch {
      // Redis down — the memory mirror above already answered for tokens
      // revoked on this instance; fail open for the rest.
      return false;
    }
  }
  return false;
}

function bearerToken(req: MedusaRequest): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") return null;
  const [scheme, token] = header.split(/\s+/, 2);
  if (!scheme || scheme.toLowerCase() !== "bearer" || !token) return null;
  return token;
}

/**
 * Global guard: reject any request presenting a revoked bearer token. Cheap
 * for anonymous traffic (no auth header → immediate next()).
 */
export async function rejectRevokedTokens(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  try {
    const token = bearerToken(req);
    if (token && (await isTokenRevoked(token))) {
      return res.status(401).json({
        type: "unauthorized",
        message: "This session has been signed out. Please sign in again.",
      });
    }
  } catch {
    /* fail-open — never let denylist plumbing take the API down */
  }
  return next();
}
