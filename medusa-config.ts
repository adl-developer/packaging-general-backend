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
  // Experimental admin "view configurations" — allows customizing the Orders
  // table columns so the custom_display_id ("PG-YYYY-XXX", stamped by
  // src/subscribers/order-placed-custom-display-id.ts) can be shown instead of
  // the serial #N. Requires a db:migrate after enabling. The column must then
  // be added once by hand in the admin Orders list (adjust columns → Custom
  // Display ID).
  featureFlags: {
    view_configurations: true,
  },
  admin: {
    backendUrl: process.env.MEDUSA_BACKEND_URL || "http://localhost:9000",
  },
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
    // Admin sessions stored in Redis (parity with Ink2Screen). Requires REDIS_URL.
    redisUrl: process.env.REDIS_URL,
    // pg pool sized for the Standard 2 GB Render instance (upgraded from the
    // 512 MB Starter 2026-07-20). max:10 allows real-traffic concurrency while
    // staying under Neon's connection cap. ⚠ KEEP min:0 — it lets the pool
    // drain to zero when idle so Neon can scale-to-zero (free-tier CU-hour
    // budget — see the neon-cost-scale-to-zero memory). Do NOT raise min.
    databaseDriverOptions: {
      // Once databaseDriverOptions is set, MikroORM no longer derives ssl from
      // the URL's sslmode, so set it explicitly for managed PG. Skipped for the
      // local Docker PG (no TLS). rejectUnauthorized:false because managed PG
      // certs aren't in Node's default CA chain (connection is still encrypted).
      ...(dbIsLocal
        ? {}
        : { connection: { ssl: { rejectUnauthorized: false } } }),
      pool: { min: 0, max: 10 },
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
    // Public product media: Cloudflare R2 via its S3-compatible API.
    // Credentials live only in the backend environment. The public custom
    // domain is returned to browsers; the S3 API endpoint is never exposed.
    //
    // ⚠ NOT `@medusajs/medusa/file-s3` — that provider always sends
    // `ACL: public-read`, which R2 answers with a 501, and it exposes no way
    // to turn that off. `src/modules/file-r2` is the same provider minus the
    // ACL; the full reasoning is in its service.ts header.
    {
      resolve: "@medusajs/medusa/file",
      options: {
        providers: [
          {
            resolve: "./src/modules/file-r2",
            id: "r2",
            options: {
              file_url: process.env.R2_PUBLIC_URL,
              access_key_id: process.env.R2_ACCESS_KEY_ID,
              secret_access_key: process.env.R2_SECRET_ACCESS_KEY,
              bucket: process.env.R2_BUCKET,
              endpoint: process.env.R2_ENDPOINT,
              // ⚠ TRAILING SLASH IS LOAD-BEARING. Keys are built as
              // `${prefix}${name}-${ulid}${ext}` with no separator, so
              // "products" (no slash) yields `productsbox-shipping-…` — a flat
              // key with a mangled filename, not a folder.
              prefix: "products/",
              // Safe as `immutable` only because every key carries a ULID.
              cache_control: "public, max-age=31536000, immutable",
            },
          },
        ],
      },
    },

    // Portal invite links last a WEEK, not Medusa's default 24 hours (client
    // request, 2026-08-10). `valid_duration` drives BOTH the invite JWT's
    // expiry and the `expires_at` column — see
    // node_modules/@medusajs/user/dist/services/user-module.js.
    //
    // ⚠⚠ `transformModules()` REPLACES a module's options WHOLESALE — it does
    // NOT deep-merge with the defaults `defineConfig` supplies
    // (@medusajs/utils/dist/common/define-config.js: `acc[serviceName] =
    // moduleConfig`). So `jwt_secret` MUST be re-supplied here. Omit it and the
    // UserModuleService constructor throws "No jwt_secret was provided" and THE
    // BACKEND WILL NOT BOOT. It must stay the same value as
    // projectConfig.http.jwtSecret or existing invite tokens stop verifying.
    {
      resolve: "@medusajs/medusa/user",
      options: {
        jwt_secret: requireEnv("JWT_SECRET"),
        valid_duration: 60 * 60 * 24 * 7, // 7 days
      },
    },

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
              // Max entries in the in-process Map before oldest are evicted
              // (FIFO). Raised from the 512 MB-era 500 after the 2026-07-20
              // upgrade to Standard 2 GB; the module's own default is 5000.
              maxInMemoryEntries: 2000,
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

    // ── Transactional SMS (Arkesel) + WhatsApp (Twilio) ──────────────────
    // Disabled until SMS_ENABLED=true + provider creds are set. Owns the
    // sms_message delivery-tracking table (needs db:migrate). See .env.template.
    { resolve: "./src/modules/sms" },

    // ── Order ops: worker claim/assignment + 5-stage flow + activity log ─
    // Backs the CMS-Admin dashboard/claim/timeline admin extensions.
    // Advisory layer only — does not drive Medusa's native order state.
    { resolve: "./src/modules/order-ops" },

    // ── Fulfillment: manual + Yango Delivery ─────────────────────────────
    // Provider ids resolve to `${identifier}_${id}`:
    //   manual_manual  (built-in, kept for Store Pickup / admin overrides)
    //   yango_yango    (custom — src/modules/yango-delivery)
    // The fulfillment module is included with Medusa core; we register it
    // explicitly here to attach our Yango provider alongside manual.
    //
    // Yango Delivery requires:
    //   • an OAuth token (issued from the Yango personal account → Integration tab;
    //     invalidated whenever the account password is rotated)
    //   • configured warehouse coordinates (Yango has no geocoder)
    // The storefront's delivery-form persists customer lat/lng onto
    // shipping_address.metadata (geocoded via Google Places). All claims are
    // SCHEDULED with a configurable pickup lead time (default 24h);
    // storefront copy reads "2–3 business days".
    {
      resolve: "@medusajs/medusa/fulfillment",
      options: {
        providers: [
          {
            resolve: "@medusajs/medusa/fulfillment-manual",
            id: "manual",
          },
          {
            resolve: "./src/modules/yango-delivery",
            id: "yango",
            options: {
              oauthToken: process.env.YANGO_OAUTH_TOKEN,
              baseUrl: process.env.YANGO_BASE_URL,
              warehouse: {
                name: process.env.YANGO_WAREHOUSE_NAME || "Packaging General — Accra",
                phone: process.env.YANGO_WAREHOUSE_PHONE || "",
                address: process.env.YANGO_WAREHOUSE_ADDRESS || "",
                city: process.env.YANGO_WAREHOUSE_CITY || "Accra",
                country: process.env.YANGO_WAREHOUSE_COUNTRY || "Ghana",
                lat: Number(process.env.YANGO_WAREHOUSE_LAT),
                lng: Number(process.env.YANGO_WAREHOUSE_LNG),
              },
              markupPercent: process.env.YANGO_MARKUP_PERCENT != null
                ? Number(process.env.YANGO_MARKUP_PERCENT)
                : 15,
              defaultTaxiClass: process.env.YANGO_TAXI_CLASS || "express",
              pickupLeadHours: process.env.YANGO_PICKUP_LEAD_HOURS != null
                ? Number(process.env.YANGO_PICKUP_LEAD_HOURS)
                : 24,
              itemCostCurrency: process.env.YANGO_ITEM_COST_CURRENCY || "GHS",
            },
          },
        ],
      },
    },
  ],
})
