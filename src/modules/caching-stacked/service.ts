import { Logger } from "@medusajs/framework/types"
import Redis from "ioredis"
import { REDIS_LIVENESS_OPTIONS } from "../../utils/redis-options"

// One socket per Redis URL, shared across all instantiations in the same process.
const clientPool = new Map<string, Redis>()

type CacheEntry = {
  value: unknown
  expiresAt: number | null // ms timestamp, null = no expiry
}

/**
 * Shape stored in Redis. Embedding expiresAt avoids a second TTL round-trip
 * on L2 hits — one GET gives us both the data and the expiry.
 */
type RedisPayload = {
  v: unknown
  e: number | null // ms timestamp, null = no expiry
}

type Options = {
  redisUrl?: string
  /** Max entries to hold in the in-process Map before FIFO eviction (default: 5000) */
  maxInMemoryEntries?: number
  /** Default TTL in seconds used when callers don't pass one (default: 30) */
  ttl?: number
}

/**
 * Two-tier cache provider:
 *   L1 – in-process Map (fast, bounded by maxInMemoryEntries)
 *   L2 – Redis (large, shared across instances / survives restarts) — OPTIONAL
 *
 * If no Redis URL is configured the provider runs **L1-only**: every method
 * degrades to the in-process Map and never touches Redis. This lets a single
 * instance drop Redis entirely (no Upstash usage, no extra ioredis client in
 * RSS) while keeping all caching behaviour correct for one process.
 *
 * Read path:  L1 hit → return immediately.
 *             L1 miss → (L2 on) fetch from Redis, warm L1, return; (L2 off) null.
 * Write path: write to L1, and to Redis when L2 is on.
 * Invalidate: delete from L1, and from Redis when L2 is on.
 */
export class StackedCacheService {
  static identifier = "caching-stacked"

  private redis: Redis | null
  private l2Enabled: boolean
  private store: Map<string, CacheEntry>
  private maxEntries: number
  private defaultTtl: number
  protected logger_: Logger

  constructor({ logger }: { logger: Logger }, options?: Options) {
    this.logger_ = logger
    this.store = new Map()
    this.maxEntries = options?.maxInMemoryEntries ?? 5000
    this.defaultTtl = options?.ttl ?? 30

    // Medusa may register this via asClass (no second arg). Fall back to env var.
    // No Redis URL → run L1 (in-memory) ONLY. Safe on a single instance: it just
    // means the cache isn't shared across instances and doesn't survive restarts
    // (same trade-off as the in-memory event bus / workflow engine).
    const redisUrl = options?.redisUrl ?? process.env.REDIS_URL
    if (!redisUrl) {
      this.l2Enabled = false
      this.redis = null
      this.logger_.info(
        "[StackedCache] No REDIS_URL — running L1 (in-memory) only; L2 disabled."
      )
      return
    }

    this.l2Enabled = true
    if (!clientPool.has(redisUrl)) {
      const isTls = redisUrl.startsWith("rediss://")
      // Liveness options: a half-open socket must surface as a caught L2
      // error (→ miss) within commandTimeout, never as a stalled read. See
      // utils/redis-options.ts for the 2026-09-16 incident this guards.
      const client = new Redis(redisUrl, {
        ...REDIS_LIVENESS_OPTIONS,
        ...(isTls && { tls: { rejectUnauthorized: false } }),
      })
      client.on("error", (err) => {
        logger.warn(`[StackedCache] Redis error: ${err.message}`)
      })
      clientPool.set(redisUrl, client)
    }
    this.redis = clientPool.get(redisUrl)!
  }

  private isExpired(entry: CacheEntry): boolean {
    return entry.expiresAt !== null && Date.now() > entry.expiresAt
  }

  /** Evict the oldest entry when the store is at capacity (FIFO). */
  private evictIfNeeded(): void {
    if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value
      if (oldest) this.store.delete(oldest)
    }
  }

  private setL1(key: string, value: unknown, ttlSeconds: number | null): void {
    this.evictIfNeeded()
    this.store.set(key, {
      value,
      expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null,
    })
  }

  // ─── helpers ─────────────────────────────────────────────────────────────

  /** Non-blocking SCAN-based key search (safe alternative to KEYS). */
  private async scanKeys(redis: Redis, pattern: string): Promise<string[]> {
    const results: string[] = []
    let cursor = "0"
    do {
      const [nextCursor, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 100)
      cursor = nextCursor
      results.push(...keys)
    } while (cursor !== "0")
    return results
  }

  // ─── ICacheService implementation ────────────────────────────────────────

  async get<T>(key: string): Promise<T | null> {
    // L1 — in-memory
    const entry = this.store.get(key)
    if (entry) {
      if (!this.isExpired(entry)) {
        return entry.value as T
      }
      this.store.delete(key)
    }

    // L1-only mode → an L1 miss is a hard miss; never touch Redis.
    if (!this.l2Enabled || !this.redis) return null
    const redis = this.redis

    // L2 — Redis (single GET; expiry is embedded in the payload — no extra TTL call)
    try {
      const raw = await redis.get(key)
      if (!raw) return null

      const payload = JSON.parse(raw) as RedisPayload

      // Compute remaining TTL in seconds from the embedded timestamp
      let remainingTtlSeconds: number | null = null
      if (payload.e !== null) {
        remainingTtlSeconds = Math.floor((payload.e - Date.now()) / 1000)
        if (remainingTtlSeconds <= 0) {
          // Already expired in Redis but not yet evicted — treat as a miss
          return null
        }
      }

      // Warm L1 so the next read never touches Redis
      this.setL1(key, payload.v, remainingTtlSeconds)

      return payload.v as T
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      this.logger_.warn(`[StackedCache] get("${key}") L2 error: ${msg}`)
      return null
    }
  }

  async set(key: string, data: unknown, ttl?: number): Promise<void> {
    const effectiveTtl = ttl ?? this.defaultTtl
    const expiresAt = effectiveTtl ? Date.now() + effectiveTtl * 1000 : null

    // Write L1 immediately
    this.setL1(key, data, effectiveTtl || null)

    // L1-only mode → done.
    if (!this.l2Enabled || !this.redis) return
    const redis = this.redis

    // Write L2 with expiry embedded — no separate TTL round-trip needed on reads
    try {
      const payload: RedisPayload = { v: data, e: expiresAt }
      const serialized = JSON.stringify(payload)
      if (effectiveTtl) {
        await redis.set(key, serialized, "EX", effectiveTtl)
      } else {
        await redis.set(key, serialized)
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      this.logger_.warn(`[StackedCache] set("${key}") L2 error: ${msg}`)
    }
  }

  async invalidate(key: string): Promise<void> {
    // Remove from both tiers
    this.store.delete(key)

    if (!this.l2Enabled || !this.redis) return
    const redis = this.redis
    try {
      await redis.del(key)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      this.logger_.warn(`[StackedCache] invalidate("${key}") L2 error: ${msg}`)
    }
  }

  /**
   * Called by Medusa's caching module on entity-change events.
   * Supports clearing a single key, a set of tag-prefixed keys, or everything.
   */
  async clear({
    key,
    tags,
  }: {
    key?: string
    tags?: string[]
    options?: Record<string, unknown>
  } = {}): Promise<void> {
    if (key) {
      // Clear a specific key from both tiers
      this.store.delete(key)
      if (this.l2Enabled && this.redis) {
        try {
          await this.redis.del(key)
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err)
          this.logger_.warn(`[StackedCache] clear("${key}") L2 error: ${msg}`)
        }
      }
      return
    }

    if (tags?.length) {
      // Clear all in-memory entries whose keys start with any of the given tags
      for (const tag of tags) {
        for (const k of this.store.keys()) {
          if (k.startsWith(tag)) this.store.delete(k)
        }
        // Redis: delete by pattern using SCAN (non-blocking, safe at any scale)
        if (this.l2Enabled && this.redis) {
          const redis = this.redis
          try {
            const matched = await this.scanKeys(redis, `${tag}*`)
            if (matched.length) await redis.del(...matched)
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err)
            this.logger_.warn(`[StackedCache] clear(tag="${tag}") L2 error: ${msg}`)
          }
        }
      }
      return
    }

    // No key or tags — clear everything in L1; leave Redis intact to avoid
    // nuking shared data across instances on a simple "clear all" signal.
    this.store.clear()
  }
}
