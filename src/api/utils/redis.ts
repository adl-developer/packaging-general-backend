import Redis from "ioredis";

/**
 * Lazy shared Redis connection for API-layer concerns (rate limiting, token
 * denylist). Separate from the caching/locking module clients on purpose —
 * those are module-scoped and not resolvable from plain middleware.
 *
 * Returns null when REDIS_URL is unset (local Redis-free dev); callers fall
 * back to their in-memory path. Commands fail fast while disconnected
 * (enableOfflineQueue: false) so a Redis outage degrades to the in-memory
 * fallback instead of stalling requests.
 */
let client: Redis | null | undefined;

export function getRedis(): Redis | null {
  if (client !== undefined) return client;
  const url = process.env.REDIS_URL;
  if (!url) {
    client = null;
    return client;
  }
  client = new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });
  // Without a listener ioredis turns connection errors into uncaught
  // exceptions that crash the process.
  client.on("error", (err) => {
    console.warn(`[api-redis] ${err.message}`);
  });
  return client;
}
