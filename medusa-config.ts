import { loadEnv, defineConfig } from '@medusajs/framework/utils'

loadEnv(process.env.NODE_ENV || 'development', process.cwd())

/** Fail fast on missing security-critical env vars instead of silently
 *  defaulting to an insecure value. */
const requireEnv = (name: string): string => {
  const value = process.env[name]
  if (!value) {
    throw new Error(`${name} environment variable is required`)
  }
  return value
}

/** Managed Postgres (Neon/Render) requires TLS; the local Docker PG does not.
 *  Key off the DB host rather than NODE_ENV so SSL is applied correctly in
 *  every context (Pre-Deploy migrate, runtime, local dev). */
const dbUrl = process.env.DATABASE_URL || ""
const dbIsLocal = dbUrl.includes("localhost") || dbUrl.includes("127.0.0.1")

module.exports = defineConfig({
  admin: {
    backendUrl: process.env.MEDUSA_BACKEND_URL || "http://localhost:9000",
  },
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
    // NOTE: projectConfig.redisUrl intentionally omitted → admin sessions use
    // the in-memory store instead of Redis. Cuts per-auth Redis calls + one
    // ioredis client's RSS. Trade-off: admins re-login after a restart/deploy
    // (fine on a single instance — same class as event-bus-local). Set this
    // back only when scaling to multiple instances behind a load balancer.
    // Small pg pool — on a 512 MB instance every idle connection is RSS we
    // can't spare; also keeps us well under Neon's free-tier connection cap.
    // min:0 lets the pool drain to zero when idle (first query reconnects).
    databaseDriverOptions: {
      // Managed Postgres (Neon/Render) requires TLS. Once databaseDriverOptions
      // is set, MikroORM no longer derives ssl from the URL's sslmode, so we set
      // it explicitly. Gated to non-dev so the local Docker PG (no TLS) still
      // connects. rejectUnauthorized:false because managed PG certs aren't in
      // Node's default CA chain (connection is still encrypted).
      ...(process.env.NODE_ENV !== "development"
        ? { connection: { ssl: { rejectUnauthorized: false } } }
        : {}),
      pool: { min: 0, max: 5 },
    },
    http: {
      storeCors: process.env.STORE_CORS!,
      adminCors: process.env.ADMIN_CORS!,
      authCors: process.env.AUTH_CORS!,
      jwtSecret: requireEnv("JWT_SECRET"),
      cookieSecret: requireEnv("COOKIE_SECRET"),
    },
  },
  modules: [
    // ── Payments: Paystack ───────────────────────────────────────────────
    // GHS pricing; Mobile Money (MTN/Vodafone/AirtelTigo) + Card handled by
    // Paystack's Ghana channels. Provider id resolves to `pp_paystack`
    // (Medusa builds `pp_${identifier}` and the plugin's identifier is
    // "paystack" — do NOT add an `id` here or it becomes `pp_paystack_<id>`).
    // Configure the Paystack dashboard webhook → <backend-url>/hooks/payment/paystack
    {
      resolve: "@medusajs/medusa/payment",
      options: {
        providers: [
          {
            resolve: "medusa-payment-paystack",
            options: {
              secret_key: process.env.PAYSTACK_SECRET_KEY,
            },
          },
        ],
      },
    },

    // ── Event bus: in-memory ─────────────────────────────────────────────
    // No Redis polling on idle. Events are NOT durable across restarts and do
    // NOT fan out across instances. Switch back to event-bus-redis only when
    // horizontally scaling to multiple backend instances.
    {
      resolve: "@medusajs/medusa/event-bus-local",
    },

    // ── Workflow engine: in-memory ───────────────────────────────────────
    // No BullMQ polling. Workflows are not durable/distributed across
    // instances. Switch back to workflow-engine-redis when scaling out.
    {
      resolve: "@medusajs/medusa/workflow-engine-inmemory",
    },

    // ── Cache: two-tier stacked (in-process L1 → Redis L2) ───────────────
    {
      resolve: "@medusajs/medusa/caching",
      options: {
        providers: [
          {
            resolve: "./src/modules/caching-stacked",
            id: "caching-stacked",
            is_default: true,
            options: {
              redisUrl: process.env.REDIS_URL,
              // Max entries in the in-process Map before oldest are evicted (FIFO)
              maxInMemoryEntries: 500,
              // Default TTL (seconds) when callers don't specify one
              ttl: 30,
            },
          },
        ],
      },
    },

    // ── Distributed locking: Postgres advisory locks ────────────────────
    // Moved OFF Redis to save Upstash free-tier commands (500k/mo). Locking
    // was the dominant remaining Redis consumer — every cart/order/inventory
    // workflow acquires a lock (SET NX + DEL per op). Postgres advisory locks
    // use the DB we already have (NOT Upstash-metered) and are correct on a
    // single instance. REQUIRES the NON-pooled DATABASE_URL (session-level
    // locks) — already mandated by the prod checklist. To scale horizontally
    // later, this still works (advisory locks are cluster-wide).
    {
      resolve: "@medusajs/medusa/locking",
      options: {
        providers: [
          {
            resolve: "@medusajs/medusa/locking-postgres",
            id: "locking-postgres",
            is_default: true,
          },
        ],
      },
    },

    // ── Transactional email (nodemailer SMTP) ────────────────────────────
    { resolve: "./src/modules/email" },
  ],
})
