import type { RedisOptions } from "ioredis"

/**
 * Socket-liveness options that EVERY long-lived ioredis client we construct
 * ourselves must carry (the API-layer client in api/utils/redis.ts and the
 * caching-stacked L2 client). Medusa's own locking/event-bus clients are
 * configured in medusa-config.ts and are not covered here.
 *
 * Why (prod incident 2026-09-16): Upstash dropped the TCP connection without
 * a FIN (`read ECONNABORTED`, later `read ETIMEDOUT`). ioredis still reported
 * the socket as ready, so every INCR the rate limiter sent was written into a
 * dead socket and — with no command timeout — waited for the OS to give up on
 * it (~15 min). Every route behind a rate limiter (checkout delivery step,
 * order lookup, password reset, shipping quotes…) hung for that long, while
 * routes without one answered in a second.
 *
 * - `commandTimeout` turns that wait into a rejected promise. Both callers
 *   already catch and degrade (rate limiter → in-process window; cache → L2
 *   miss), so a Redis stall now costs 1.5 s, not 15 min.
 * - `keepAlive` makes the kernel notice a half-open socket in seconds instead
 *   of minutes, so ioredis reconnects before the next request lands on it.
 * - `connectTimeout` bounds the reconnect itself.
 */
export const REDIS_LIVENESS_OPTIONS: Pick<
  RedisOptions,
  "connectTimeout" | "commandTimeout" | "keepAlive"
> = {
  connectTimeout: 3_000,
  commandTimeout: 1_500,
  keepAlive: 10_000,
}
