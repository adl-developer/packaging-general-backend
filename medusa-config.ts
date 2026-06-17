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
    // Admin sessions stored in Redis (parity with Ink2Screen). Requires REDIS_URL.
    redisUrl: process.env.REDIS_URL,
    // Small pg pool — on a 512 MB instance every idle connection is RSS we
    // can't spare; also keeps us well under Neon's free-tier connection cap.
    // min:0 lets the pool drain to zero when idle (first query reconnects).
    databaseDriverOptions: {
      // Once databaseDriverOptions is set, MikroORM no longer derives ssl from
      // the URL's sslmode, so set it explicitly for managed PG. Skipped for the
      // local Docker PG (no TLS). rejectUnauthorized:false because managed PG
      // certs aren't in Node's default CA chain (connection is still encrypted).
      ...(dbIsLocal
        ? {}
        : { connection: { ssl: { rejectUnauthorized: false } } }),
      pool: { min: 0, max: 5 },
    },
    http: {
      // CORS lists are security boundaries — fail fast when unset instead of
      // silently passing undefined through the `!` assertion.
      storeCors: requireEnv("STORE_CORS"),
      adminCors: requireEnv("ADMIN_CORS"),
      authCors: requireEnv("AUTH_CORS"),
      jwtSecret: requireEnv("JWT_SECRET"),
      cookieSecret: requireEnv("COOKIE_SECRET"),
      // Must match the storefront's auth-cookie maxAge (auth.ts). 24h bounds
      // the stolen-token window and the in-memory denylist fallback when
      // Redis is unavailable (see api/utils/token-denylist.ts).
      jwtExpiresIn: "24h",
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

    // ── Distributed locking: Redis (parity with Ink2Screen) ─────────────
    // Requires REDIS_URL (the rediss:// TCP string).
    {
      resolve: "@medusajs/medusa/locking",
      options: {
        providers: [
          {
            resolve: "@medusajs/medusa/locking-redis",
            id: "locking-redis",
            is_default: true,
            options: {
              redisUrl: process.env.REDIS_URL,
            },
          },
        ],
      },
    },

    // ── Transactional email (nodemailer SMTP) ────────────────────────────
    // For Twilio email, point EMAIL_SMTP_* at Twilio SendGrid
    // (smtp.sendgrid.net, user "apikey", pass = SendGrid API key).
    { resolve: "./src/modules/email" },

    // ── Transactional SMS (Twilio by default) ────────────────────────────
    // Disabled until SMS_ENABLED=true + Twilio creds are set. See .env.template.
    { resolve: "./src/modules/sms" },
  ],
})
