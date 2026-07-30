# Backend — Packaging General (Medusa v2)

Medusa **2.15.x** commerce backend · Postgres · Redis (optional) · Paystack · TypeScript.
See the root `../CLAUDE.md` for project-wide rules. **The user runs `medusa develop`/`start`/`db:migrate`/`exec` — do not run those for them.**

## Source layout (`src/`)

- `modules/email/` — SMTP (nodemailer), provider-agnostic, disabled-by-default, never-throws. `family:4` IPv4 fix for Render. Templates: order-confirmation, account-welcome.
- `modules/sms/` — Twilio default (`SmsModuleService`: `send`, `sendOrderConfirmation`, `sendOrderStatusUpdate`, `normalizeGhanaMsisdn` → `233XXXXXXXXX`). Also supports arkesel/hubtel/mnotify/log.
- `modules/caching-stacked/` — L1 in-process Map + optional L2 Redis (TLS autodetect on `rediss://`). **Redis-optional**: no `REDIS_URL` → L1-only.
- `subscribers/` — `order-placed-email`, `customer-created-email`, `password-reset-email`, `order-placed-sms`, `order-status-sms`.
- `api/store`, `api/admin`, `api/middlewares.ts` — custom routes incl. `store/order-lookup` and `store/active-promotion`.
- `workflows/`, `jobs/`, `links/`, `migration-scripts/`, `scripts/` (seed + build-time patches), `admin/` (dashboard customizations).

## Payments — Paystack (`medusa-payment-paystack` 2.1.0)

- Provider id resolves to **`pp_paystack`**. Medusa builds `pp_${identifier}${id?'_'+id:''}` and the plugin's `identifier="paystack"` → **do NOT pass `id`** in the provider config (would become `pp_paystack_paystack`).
- **⚠ Amount-rounding plugin bug (patched):** `initiatePayment` computes `Number(amount)*100` with **no rounding** → Ghana tax totals produce floats (`40.78*100 = 4078.0000000005`) → Paystack rejects `"amount" must be an integer` → Pay fails. Fix is a **build-time source patch** (`scripts/patch-paystack-rounding.mjs`, idempotent) → `Math.round(...)`. It patches BOTH `node_modules/...` and `.medusa/server/node_modules/...`. **Render Build Command must append** `&& cd ../.. && node scripts/patch-paystack-rounding.mjs` after the `.medusa/server` install. `refundPayment` is deliberately NOT patched — watch the refund test.
- See `storefront/CLAUDE.md` and the `paystack-checkout-flow` memory for the full call sequence.

## Notifications (Twilio + SendGrid) — code done, set creds on Render

- **SMS**: `SMS_ENABLED=true`, `SMS_PROVIDER=twilio`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM` (E.164 / approved alphanumeric) **or** `TWILIO_MESSAGING_SERVICE_SID`.
- **WhatsApp-first** (optional, `modules/sms`): `WHATSAPP_ENABLED=true` + `TWILIO_MESSAGING_SERVICE_SID` (a Messaging Service with a WhatsApp **and** SMS sender + channel fallback enabled) + `TWILIO_CONTENT_SID_ORDER_{CONFIRMATION,SHIPPED,DELIVERED,CANCELED}` (Meta-approved Content Templates). Helpers send the template via `sendTemplated`; Twilio does WhatsApp→SMS fallback. Disabled-by-default: unset → pure SMS. Missing per-type Content SID → that message falls back to free-text SMS.
- **Email** (SendGrid via SMTP, no code change): `EMAIL_SMTP_HOST=smtp.sendgrid.net`, `EMAIL_SMTP_PORT=587`, `EMAIL_SMTP_USER=apikey` (literal), `EMAIL_SMTP_PASS=<SG.…>`, `EMAIL_FROM=<verified sender>`.
- **`ADMIN_URL`** (new): base URL of the standalone admin portal (`admin/`, port 3001 locally) — a separate deploy from `FRONTEND_URL`/`siteUrl()` (the storefront). Used by staff-facing email links (e.g. `modules/email/templates/stock-alert.ts`'s "Inventory" link → `${ADMIN_URL}/inventory`). If unset, those links degrade to plain text rather than pointing at the storefront — never fall back to `FRONTEND_URL` for an admin-facing link.
- Status-change *email* built (2026-07-03): `templates/order-status.ts` + `subscribers/order-status-email.ts` — same 4 events as the SMS twin; both status subscribers honor `order.metadata.notify_email/notify_sms` prefs (absent → send).

## ⚠ Render deploy — NATIVE NODE runtime (Dockerfile is IGNORED)

Repo `github.com/adl-developer/packaging-general-backend`, branch `main`, checked out at the backend repo root (where `medusa-config.ts` lives). `MEDUSA_PROD_CHECKLIST.md` is Docker-oriented and **misleading** for this runtime.

- **No global `NODE_OPTIONS` env var** (it strangled the build). Set heap **per-command**.
- **Pin Node 22** (`.nvmrc=22`, `engines.node:">=20 <23"`; ideally `NODE_VERSION=22` in dashboard) — Node 26 has no prebuilt native binaries → 39-min source compiles.
- **Build:** `npm ci --include=dev --no-audit --no-fund && NODE_OPTIONS=--max-old-space-size=1536 npm run build && cd .medusa/server && npm install --omit=dev --no-audit --no-fund` — then append the paystack-rounding patch (above). `--include=dev` is required: Render sets `NODE_ENV=production`, which drops `ts-node` (a devDep) → `medusa build` can't load `medusa-config.ts`.
- **Pre-Deploy:** `cd .medusa/server && npx medusa db:migrate`.
- **Start:** `cd .medusa/server && NODE_OPTIONS=--max-old-space-size=1536 npm run start` (heap raised for the Standard 2 GB plan, 2026-07-20; the old 380 was for the retired 512 MB Starter and now only causes GC thrash).
- Keep `package-lock.json` in sync (`npm install --package-lock-only`) to preserve Render's build cache.
- `postinstall` (`scripts/postinstall.mjs`) must stay **existence-guarded** — `medusa build` copies the postinstall hook into `.medusa/server/package.json` but NOT `scripts/`, so an unguarded hook → `MODULE_NOT_FOUND` during the runtime install.

## Memory / Redis on Render — **Standard 2 GB since 2026-07-20**

- Plan upgraded from the 512 MB Starter (which did NOT fit Medusa v2 + admin — RSS OOM-crashloops). At 2 GB: runtime heap 1536, admin stays on Render, and `medusa exec`/`medusa user` in the Render web shell fit again (seeding local-against-prod also still works).
- **Config is Redis-FULL** (`locking-redis`, admin sessions in Redis, caching L2) — the old 512 MB-era "Redis cuts" (locking-postgres, in-memory sessions) were reverted; **don't re-apply them**: `locking-postgres` advisory locks hold session-level DB connections that block Neon scale-to-zero (see the `neon-cost-scale-to-zero` memory). `caching-stacked` remains Redis-optional by code (no `REDIS_URL` → L1-only) for local dev.
- If using Upstash, `REDIS_URL` must be the **TCP `rediss://`** string (ioredis), NOT the REST URL/token — REST creds give `connect ENOENT`.
- `databaseDriverOptions` (pool min/max) makes MikroORM **stop deriving SSL from the URL** → add `connection:{ ssl:{ rejectUnauthorized:false } }` gated by DB host (not local) or migrations fail "connection is insecure".
- pg pool is `{ min: 0, max: 10 }` — ⚠ **keep `min: 0`**: it lets connections drain so Neon can scale-to-zero (free-tier CU-hour budget), not a leftover memory cut.
