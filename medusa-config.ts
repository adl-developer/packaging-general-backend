import { loadEnv, defineConfig } from '@medusajs/framework/utils'
import { randomInt } from 'crypto'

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

/** TLS for Postgres is decided by the DB HOST, not NODE_ENV, so it is right in
 *  every context (Pre-Deploy migrate, runtime, local dev):
 *   - ON  for a managed PG reached over the public internet — Render's EXTERNAL
 *         host (`dpg-….oregon-postgres.render.com`), Neon, etc.
 *   - OFF for the local Docker PG (localhost / 127.0.0.1) and for Render's
 *         INTERNAL host (`dpg-…-a`: a bare, dot-less name on Render's private
 *         network that does not speak TLS and never leaves the datacenter).
 *  The internal host is what prod should use — the external proxy path was
 *  measured at 45–70 ms per SQL statement on 2026-09-08 (docs/perf/), which
 *  made every cart write 4–5 s. `DATABASE_SSL=true|false` overrides the host
 *  heuristic from the dashboard if it ever guesses wrong. An unparseable URL
 *  fails toward TLS ON (the previous behaviour for anything non-local). */
const dbUrl = process.env.DATABASE_URL || ""
const dbHost = (() => {
  try {
    return new URL(dbUrl).hostname
  } catch {
    return ""
  }
})()
const dbIsPrivate =
  dbHost === "localhost" ||
  dbHost === "127.0.0.1" ||
  (dbHost !== "" && !dbHost.includes("."))
const dbUseSsl =
  process.env.DATABASE_SSL === "true" ||
  (process.env.DATABASE_SSL !== "false" && !dbIsPrivate)

/** Customer "Continue with Google" (2026-09-29). Registered ONLY when both
 *  credentials are set: the provider throws at boot without a secret, so an
 *  unconditional entry would take the whole backend down until Render has
 *  GOOGLE_CLIENT_SECRET. The storefront sends its own callback_url on every
 *  sign-in (www and app.* both work); callbackUrl is only the fallback. Each
 *  one must be listed under the OAuth client's Authorized redirect URIs. */
const googleAuthProvider =
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
    ? {
        resolve: "@medusajs/medusa/auth-google",
        id: "google",
        options: {
          clientId: process.env.GOOGLE_CLIENT_ID,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET,
          callbackUrl:
            process.env.GOOGLE_CALLBACK_URL ||
            `${(process.env.FRONTEND_URL || "https://www.packaginggeneral.com")
              .split(",")[0]
              .trim()
              .replace(/\/+$/, "")}/auth/google/callback`,
        },
      }
    : null

/**
 * The customer-facing order number "PG-ORD-7K2M9Q" (client, 2026-10-06),
 * written into the order's own `custom_display_id` column AS THE ROW IS
 * INSERTED, so every order.placed email and SMS already has it. The format,
 * alphabet and parsing live in src/utils/order-number.ts; this copy of the
 * generator stays here so this config keeps importing no project code (it
 * never has, and `medusa build` compiles it separately from src/).
 *
 * ⚠ Called with `this` bound to the order module service — hence `function`,
 * not an arrow. The column has a unique index, so a clash would fail the
 * whole order creation AFTER the customer paid; the lookup below makes that
 * a retry instead (odds of even one retry are ~1 in a million per order at
 * 1,000 orders).
 */
const ORDER_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
async function generateOrderCode(
  this: { listOrders: (f: object, c: object, ctx?: unknown) => Promise<unknown[]> },
  _data: unknown,
  sharedContext?: unknown
): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt++) {
    let body = ''
    for (let i = 0; i < 6; i++) {
      body += ORDER_CODE_ALPHABET[randomInt(ORDER_CODE_ALPHABET.length)]
    }
    const code = `PG-ORD-${body}`
    const taken = await this.listOrders(
      { custom_display_id: code },
      { select: ['id'], take: 1 },
      sharedContext
    )
    if (!taken.length) return code
  }
  throw new Error('Could not find a free order number after 8 attempts')
}

module.exports = defineConfig({
  // Experimental admin "view configurations": lets Medusa's own admin Orders
  // table show `custom_display_id` (the "PG-ORD-7K2M9Q" number, see
  // generateOrderCode above) instead of the serial #N. The column must be
  // added once by hand in that admin Orders list (adjust columns → Custom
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
    // pg pool sized for the Standard 2 GB Render instance (1 vCPU). max:10
    // allows real-traffic concurrency well under Render Postgres' 100-connection
    // cap. min:2 keeps two warm connections: the old `min: 0` was a Neon
    // scale-to-zero rule (the DB moved to always-on Render Postgres 2026-08-18)
    // and it cost a fresh TLS handshake — measured +530 ms — on the first
    // request after ~40 s idle, i.e. on almost every real customer action.
    // Idle connections above min are kept for 10 minutes instead of knex's
    // 30-second default for the same reason.
    databaseDriverOptions: {
      // Once databaseDriverOptions is set, MikroORM no longer derives ssl from
      // the URL's sslmode, so set it explicitly (see dbUseSsl above).
      // rejectUnauthorized:false because managed PG certs aren't in Node's
      // default CA chain (the connection is still encrypted).
      ...(dbUseSsl
        ? { connection: { ssl: { rejectUnauthorized: false } } }
        : {}),
      pool: { min: 2, max: 10, idleTimeoutMillis: 600_000 },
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
      // Without this map Medusa lets EVERY actor use EVERY provider — adding
      // Google would open /auth/user/google for staff. Staff stay emailpass.
      authMethodsPerActor: {
        user: ["emailpass"],
        customer: googleAuthProvider ? ["emailpass", "google"] : ["emailpass"],
      },
    },
  },
  modules: [
    // ⚠ Declaring the auth module REPLACES Medusa's default options (see the
    // user-module note below), so emailpass must be re-listed or password
    // sign-in disappears for customers AND staff.
    {
      resolve: "@medusajs/medusa/auth",
      options: {
        providers: [
          { resolve: "@medusajs/medusa/auth-emailpass", id: "emailpass" },
          ...(googleAuthProvider ? [googleAuthProvider] : []),
        ],
      },
    },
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
    // Order numbers (2026-10-06): see generateOrderCode above. The order
    // module gets no default options from defineConfig, so nothing else needs
    // re-supplying here (unlike the user module below).
    {
      resolve: "@medusajs/medusa/order",
      options: { generateCustomDisplayId: generateOrderCode },
    },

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

    // ── Stock history: one row per change to an inventory level ──────────
    // Written by our stock routes, the fulfilment subscriber and the hourly
    // reconcile job; read by the Inventory screen's History dialog.
    { resolve: "./src/modules/stock-ledger" },

    // ── Fulfillment: manual + Yango Delivery ─────────────────────────────
    // Provider ids resolve to `${identifier}_${id}`:
    //   manual_manual  (built-in, kept for Store Pickup / admin overrides)
    //   yango_yango    (custom — src/modules/yango-delivery)
    // The fulfillment module is included with Medusa core; we register it
    // explicitly here to attach our Yango provider alongside manual.
    //
    // Yango Delivery needs only the OAuth token here (issued from the Yango
    // personal account → Integration tab; invalidated whenever the account
    // password is rotated). Warehouse pin, markup, fallback fee and the
    // weight ladder are edited in the portal (Settings → Business Location
    // and Settings → Platform → Delivery quotes) and reach the provider on
    // the shipping option's `data` via utils/yango-option-sync.ts — no
    // deploy to change them. Checkout charges the configured fallback fee
    // whenever a live quote is impossible.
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
            },
          },
        ],
      },
    },
  ],
})
