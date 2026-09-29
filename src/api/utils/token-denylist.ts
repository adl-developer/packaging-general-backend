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

type TokenClaims = {
  exp?: unknown;
  iat?: unknown;
  auth_identity_id?: unknown;
  actor_id?: unknown;
  actor_type?: unknown;
};

/** Decode the JWT payload WITHOUT verifying the signature. Only ever used to
 *  bound a TTL or pre-filter a token — Medusa's authenticate middleware still
 *  verifies the signature downstream, so a forged claim buys nothing. */
function decodeClaims(token: string): TokenClaims | null {
  try {
    return JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")
    ) as TokenClaims;
  } catch {
    return null;
  }
}

/** Remaining lifetime from the JWT's own exp claim. */
function tokenTtlMs(token: string, now: number): number {
  const exp = decodeClaims(token)?.exp;
  if (typeof exp === "number") {
    return Math.max(exp * 1000 - now, 0);
  }
  return FALLBACK_TTL_MS;
}

/* ─── Password-change session invalidation ─── */

/**
 * "Sign out other devices": a password change records the change time
 * (seconds) per auth identity; any JWT for that identity ISSUED BEFORE it is
 * rejected by `rejectRevokedTokens`. The marker lives exactly one JWT
 * lifetime — after that every pre-change token has expired on its own.
 *
 * Same storage story as the denylist: Redis when present (all instances,
 * survives deploys) mirrored in memory so a Redis outage still protects the
 * instance that handled the change.
 */
const passwordChangedAt = new Map<string, { at: number; expiresAt: number }>();

function pwChangeKey(authIdentityId: string): string {
  return `auth:pwchange:${authIdentityId}`;
}

export async function markPasswordChanged(
  authIdentityId: string,
  atSeconds: number = Math.floor(Date.now() / 1000)
): Promise<void> {
  const now = Date.now();
  if (passwordChangedAt.size > 10_000) {
    for (const [k, v] of passwordChangedAt) {
      if (v.expiresAt <= now) passwordChangedAt.delete(k);
    }
  }
  passwordChangedAt.set(authIdentityId, {
    at: atSeconds,
    expiresAt: now + FALLBACK_TTL_MS,
  });

  const redis = getRedis();
  if (redis) {
    try {
      await redis.set(
        pwChangeKey(authIdentityId),
        String(atSeconds),
        "PX",
        FALLBACK_TTL_MS
      );
    } catch (err) {
      console.warn(
        `[token-denylist] redis pwchange write failed — in-memory only: ${(err as Error).message}`
      );
    }
  }
}

/**
 * Account-wide marker (2026-09-29): a customer can hold two logins — email +
 * password and a linked Google identity — and the per-identity marker only
 * signs out the one that changed its password. Marking the CUSTOMER as well
 * ends every session on the account, whichever login minted it.
 */
export function customerMarkerKey(customerId: string): string {
  return `customer:${customerId}`;
}

/** True when the token's identity — or its customer account — changed its
 *  password AFTER the token was issued. Tokens without an `iat`/identity
 *  claim are left to the signature check downstream. */
export async function isIssuedBeforePasswordChange(
  token: string
): Promise<boolean> {
  const claims = decodeClaims(token);
  const id = claims?.auth_identity_id;
  const iat = claims?.iat;
  if (typeof id !== "string" || !id || typeof iat !== "number") return false;

  if (await changedAfter(id, iat)) return true;
  const actor = claims?.actor_id;
  return (
    claims?.actor_type === "customer" &&
    typeof actor === "string" &&
    !!actor &&
    (await changedAfter(customerMarkerKey(actor), iat))
  );
}

async function changedAfter(id: string, iat: number): Promise<boolean> {
  const now = Date.now();
  const local = passwordChangedAt.get(id);
  if (local) {
    if (local.expiresAt > now) {
      if (iat < local.at) return true;
    } else {
      passwordChangedAt.delete(id);
    }
  }

  const redis = getRedis();
  if (redis) {
    try {
      const raw = await redis.get(pwChangeKey(id));
      const at = raw == null ? NaN : Number(raw);
      if (Number.isFinite(at) && iat < at) return true;
    } catch {
      /* Redis down — the memory mirror already answered for this instance */
    }
  }
  return false;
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
    if (
      token &&
      ((await isTokenRevoked(token)) ||
        (await isIssuedBeforePasswordChange(token)))
    ) {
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
