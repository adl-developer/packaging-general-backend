# Backend — Packaging General (Medusa v2)

Medusa **2.15.x** commerce backend · Postgres · Redis (optional) · Paystack · TypeScript.
See the root `../CLAUDE.md` for project-wide rules. **The user runs `medusa develop`/`start`/`db:migrate`/`exec` — do not run those for them.**

## Source layout (`src/`)

- `modules/email/` — SMTP (nodemailer), provider-agnostic, disabled-by-default, never-throws. `family:4` IPv4 fix for Render. Templates: order-confirmation, account-welcome.
- `modules/sms/` — Twilio default (`SmsModuleService`: `send`, `sendOrderConfirmation`, `sendOrderStatusUpdate`, `normalizeGhanaMsisdn` → `233XXXXXXXXX`). Also supports arkesel/hubtel/mnotify/log.
- `modules/caching-stacked/` — L1 in-process Map + optional L2 Redis (TLS autodetect on `rediss://`). **Redis-optional**: no `REDIS_URL` → L1-only.
- `subscribers/` — `order-placed-email`, `customer-created-email`, `password-reset-email`, `order-placed-sms`, `order-status-sms`.
- `api/store`, `api/admin`, `api/middlewares.ts` — custom routes incl. `store/order-lookup` and `store/active-promotion`.
- `utils/cart-charges.ts` — the MOQ-tier and platform-fee syncs as reusable helpers (tiers BEFORE fee). Exposed as **`POST /store/carts/:id/sync?fields=…`** (both syncs + the cart in one request; `fields` parsed by Medusa's own store-cart query config, wired in `api/middlewares.ts`) and, for deploy skew, the older `…/moq-tiers` + `…/platform-fee` one-liners.
- **`POST /store/carts/:id/delivery?fields=…`** — the whole checkout delivery step in one request: `updateCartWorkflow` (email + addresses) → `listShippingOptionsForCartWorkflow` → choose (`utils/delivery-option.ts`: calculated first, else flat) → `addShippingMethodToCartWorkflow` → re-attach the flat option if a calculated method priced at zero → cart. Body validated by `delivery/validators.ts` (same address shape as `StoreUpdateCart`); rate-limited like the shipping-quote routes. 409 + message when the cart has no options. Replaced the storefront's four sequential calls (2026-09-09).
- `workflows/`, `jobs/`, `links/`, `migration-scripts/`, `scripts/` (seed + build-time patches), `admin/` (dashboard customizations).
- `utils/storefront-revalidate.ts` + `subscribers/storefront-revalidate-catalog.ts` — tell the storefront(s) to drop their cached catalogue/categories (product, variant, category events) and site content/promotions (the admin settings routes call it after a save). POSTs `{tags}` with `x-revalidate-secret` = `STOREFRONT_REVALIDATE_SECRET` to every base URL in `FRONTEND_URL` + `/api/revalidate`; never throws, 5 s cap per site, logs once if the secret is unset. Tags must match the storefront's `src/lib/revalidate.ts`.

## Platform fee — a LINE ITEM, not a rate (2026-08-10)

Medusa has **no order-level fee**. The configurable platform fee (Settings → Platform in
the admin portal) is therefore charged as a custom-priced **cart line item**, flagged
`metadata.pg_platform_fee`. Rules + validation: `src/api/admin/pg/settings/platform-fee.ts`
(33 unit tests). Config lives in **`store.metadata.platform_fee`** — same no-migration
home as the promo banner, read via `src/utils/platform-fee-config.ts`.

- **`POST /store/carts/:id/platform-fee`** is idempotent: it re-derives the fee and adds,
  re-prices or removes the line. Returns `changed` so the caller re-fetches only when it
  moved. Base = goods **after discount**, excluding delivery and excluding the fee line
  itself (or each sync compounds the last).
- ⚠⚠ **The storefront calls it from `getCart()`, which is what `initiatePaystack` calls
  first.** Paystack's amount is fixed at `initiatePaymentSession` — that is the only
  moment where a missed sync costs money. There is deliberately **no** cart-completion
  guard: refusing to complete a stale cart would turn any arithmetic slip into an order
  that fails *after* the customer paid.
- ⚠⚠ **It is a CHARGE, never a product** (client, 2026-08-11) — it belongs beside VAT and
  delivery, not in any item list or item count. Every document that renders it as a row
  must ALSO drop the fee line from its items and subtract it from Subtotal: the invoice
  (`invoiceBreakdown` + the email route's item filter), the **order-confirmation email**
  (`subscribers/order-placed-email.ts` filters the line and passes `platform_fee`), and
  `utils/order-receipt.ts`. Doing one without the other bills it twice.
- ⚠ **It is inside `item_total`, not additional to it.** `orderPlatformFeeTotal` reads
  what an order was **actually charged**; never recompute a placed order's fee from
  today's config.
- ⚠ Any query feeding those readers needs **`items.metadata`** in its field list — that
  is where the flag lives, and without it the fee silently reverts to being a product.
- ⚠ Default is **0% + GH₵0.00**, and a malformed stored value falls back to zero (fail
  toward not charging). Don't give it a non-zero default.

## MOQ tiers — quantity-bracketed line prices (2026-08-14)

Products can carry price tiers in **`product.metadata.tiers`** (client-approved
2026-08-14; the key had been forced `[]` since 2026-07-24). Shape and all pure logic:
`src/utils/moq-tiers.ts` (`parseMoqTiers`, `tieredUnitPrice`, `planTierRepricing`).
Each tier's multiplier scales the **variant's own flat GHS price** — this is NOT the
rejected basePrice×size×material model.

- **`POST /store/carts/:id/moq-tiers`** is the platform fee's sibling: idempotent,
  returns `changed`, re-prices goods lines via `updateLineItemInCartWorkflow` +
  `unit_price` (→ `is_custom_price`). Base prices come from the variant's flat GHS
  `price_set` price — valid only while the store is single-region/no-price-lists.
- ⚠⚠ The storefront runs it **before** the platform-fee sync (fee base =
  `unit_price × quantity`), both inside `getCart()` → same money guarantee, and the
  same deliberate no-completion-guard posture.
- ⚠ Lines it prices are flagged `metadata.pg_moq_tiered`; only flagged lines are ever
  walked back to base when tiers are removed. Unknown base price → line skipped (fail
  toward the price already charged).
- Admin write path: `tiers` on the product-form payload, validated in
  `product-form.ts` (`validateTiers` — no overlaps, nothing after an open end,
  multiplier (0,10]); `buildMetadata` normalizes through `parseMoqTiers`. ⚠ The update
  route strips `tiers` from the rebuilt metadata **only when the payload omitted the
  field** (deploy-skew guard) — a submitted empty list legitimately clears tiers.

## Product weight — REQUIRED per variant, in grams (2026-09-07)

Every variant must carry `weight` as whole grams > 0 (`validateProductForm` refuses
otherwise, naming the SKU). Checkout will sum `variant.weight × quantity` to choose the
Yango vehicle class, so a missing weight is a wrong courier, not a cosmetic gap.

- ⚠ **`product.weight` is DERIVED** — the heaviest variant (`productWeight()` in
  `product-form.ts`). Never write it from a form field; it exists for the two readers
  that still fall back to it (the Yango provider's item weight, the edit-form pre-fill).
- Products imported before this rule have a product weight and no variant weights.
  `toProductForm` pre-fills from the product weight; `scripts/backfill-variant-weights.ts`
  writes the same onto stored variants (preview by default, `-- apply` to write).
- Deploy skew: the portal must ship its weight field BEFORE this backend, or every
  product save 400s until it does.

## Payments — Paystack (`medusa-payment-paystack` 2.1.0)

- Provider id resolves to **`pp_paystack`**. Medusa builds `pp_${identifier}${id?'_'+id:''}` and the plugin's `identifier="paystack"` → **do NOT pass `id`** in the provider config (would become `pp_paystack_paystack`).
- **⚠ Amount plugin bugs (both patched):** `scripts/patch-paystack-rounding.mjs` (idempotent) fixes TWO call sites, and it patches BOTH `node_modules/...` and `.medusa/server/node_modules/...`. **Render Build Command must append** `&& cd ../.. && node scripts/patch-paystack-rounding.mjs` after the `.medusa/server` install.
  - **Charge:** `initiatePayment` computes `Number(amount)*100` with **no rounding** → Ghana tax totals produce floats (`40.78*100 = 4078.0000000005`) → Paystack rejects `"amount" must be an integer` → Pay fails. → `Math.round(...)`.
  - **Refund (added 2026-08-10):** `refundPayment` sent `Number(input.amount)` with **no ×100 at all**, paying out ~1% of the intended refund while recording the full figure. → `Math.round(Number(input.amount) * 100)`. ⚠ This is what `POST /admin/pg/orders/:id/cancel` depends on; `src/api/admin/pg/orders/[id]/cancel/__tests__/paystack-amount-patch.unit.spec.ts` fails if the patch stops applying. Treat that failure as release-blocking.
- See `storefront/CLAUDE.md` and the `paystack-checkout-flow` memory for the full call sequence.

## Product media — Cloudflare R2 (`src/modules/file-r2`)

- **⚠ Do NOT swap back to `@medusajs/medusa/file-s3`.** It always sends `ACL: "public-read"` (Medusa's `POST /admin/uploads` hard-codes `access: "public"`), R2 answers `501 … 'x-amz-acl' … not implemented`, and there is **no option to suppress it**. `src/modules/file-r2` is that provider minus the ACL; keep it in step if you upgrade Medusa. Full reasoning in its `service.ts` header.
- Two more R2 facts live in the provider, not the config: SDK ≥ 3.729 sends `x-amz-checksum-crc32` (R2 rejects it → pinned to `WHEN_REQUIRED`), and **nothing in code makes an object public** — that's the bucket's Custom Domain setting.
- **`prefix` needs its trailing slash** (`"products/"`). Keys are `${prefix}${name}-${ulid}${ext}` with no separator of their own. The ULID is what makes `cache_control: immutable` safe.
- **All five `R2_*` vars are required to boot** — the provider validates at startup.
- `/admin/pg/products` refuses image URLs outside `R2_PUBLIC_URL`'s origin (`mediaOrigin`/`isAllowedMediaUrl` in `product-form.ts`) — those URLs are rendered by the storefront *and* embedded in outgoing emails.
- `src/scripts/backfill-product-images.ts` moves the storefront's static `public/products/*` into R2 and attaches them to the catalog. **Must run locally** (the source images are in the storefront repo, not on Render). Ran against the LOCAL db 2026-08-06: 11 products, 16 images. **Preview is the default; writing needs `-- apply`** (also `force`, `dir=`).
- **⚠ `medusa exec` DOES NOT RELIABLY FORWARD FLAGS.** On 2026-08-06 `... -- --dry-run` reached the script as an EMPTY `args` — its yargs ate the flag despite the bare `--` — so the "dry run" performed a real backfill. Any `medusa exec` script taking flags must read `process.argv` as well as `ExecArgs.args`, and must make the destructive path opt-in so a swallowed flag fails to a no-op.

## Notifications (Arkesel SMS + Twilio WhatsApp + SendGrid) — code done, set creds on Render

- **SMS = Arkesel** (since 2026-09-03; `modules/sms`): `SMS_ENABLED=true`, `SMS_PROVIDER=arkesel`, `SMS_API_KEY`, `SMS_SENDER_ID` (a sender ID registered + approved in the Arkesel dashboard, ≤11 chars). `SMS_SANDBOX=true` = accepted-but-never-delivered, unbilled test mode. Adapter verified against developers.arkesel.com v2: a 200 is per-request — a bad number comes back as an `"invalid numbers"` entry with no id and is treated as a FAILED send, never a success. **⚠ `SMS_ARKESEL_API=v1` is what prod runs (2026-09-11):** v2 accepted + billed three real messages on this account that never appeared in history, never reached the network and never fired the callback, while the identical send through the legacy v1 GET (`/sms/api?action=send-sms`) was DELIVERED. v1 returns no message id and has no callback, so v1-sent `sms_message` rows keep `provider_id` null and stay "sent". Flip back to `v2` only after Arkesel confirms the fix (test: one real v2 send must appear in the dashboard's SMS History). Twilio SMS stays available as `SMS_PROVIDER=twilio` (creds below) for rollback.
- **Delivery tracking**: every accepted message (SMS or WhatsApp) is written to the module's `sms_message` table (`provider`, `provider_id`, `order_id`, `tag`, `status`, `delivered_at`; migration `Migration20260903020000`). With `MEDUSA_BACKEND_URL` + `SMS_CALLBACK_SECRET` set, Arkesel sends get `callback_url = <MEDUSA_BACKEND_URL>/webhooks/arkesel/sms-status/<secret>`; that route (`src/api/webhooks/arkesel/sms-status/[token]/route.ts`, GET+POST, no auth — Arkesel signs nothing, the secret path segment is the whole guard; wrong secret → 404) lower-cases Arkesel's status onto the row. Recording never blocks a send. Nothing in the admin READS the table yet.
- **WhatsApp-first** (optional, `modules/sms`): has its **own provider switch** `WHATSAPP_PROVIDER=twilio|off` (default twilio), independent of `SMS_PROVIDER` — hybrid Arkesel-SMS + Twilio-WhatsApp is the intended interim. `WHATSAPP_ENABLED=true` + `TWILIO_ACCOUNT_SID` + API key/auth token + `TWILIO_MESSAGING_SERVICE_SID` (a Messaging Service with a WhatsApp **and** SMS sender + channel fallback enabled) + `TWILIO_CONTENT_SID_ORDER_{CONFIRMATION,SHIPPED,DELIVERED,CANCELED}` (Meta-approved Content Templates). Helpers send the template via `sendTemplated`; Twilio does WhatsApp→SMS fallback (to TWILIO senders only — an Arkesel SMS never backs a Twilio WhatsApp). Disabled-by-default: unset → pure SMS. Missing per-type Content SID → that message falls back to free-text SMS. Phase 2 (not built): an Arkesel **KOVA IQ** adapter — `POST https://kova-api.arkesel.com/ext-api/v1/whatsapp-business/{org}/send-template-message`, header `X-API-Token`, body `{to, inbox_id, template_id, components}`; needs a KOVA account, a WhatsApp inbox (Meta verification via Arkesel as BSP), approved templates, and our OWN WhatsApp→SMS fallback.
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
- pg pool is `{ min: 2, max: 10, idleTimeoutMillis: 600000 }` since 2026-09-09 (the old `min: 0` was a Neon scale-to-zero rule; on always-on Render Postgres it only cost a +530 ms reconnect on the first request after idle).
- ⚠⚠ **`DATABASE_URL` on Render MUST be the INTERNAL host** (`dpg-…-a`, no domain, no TLS) — `medusa-config.ts` decides TLS by hostname (`DATABASE_SSL=true|false` overrides). The external host went through a public proxy at 62.7 ms per SQL statement vs 0.3 ms internal (measured 2026-09-09) and made every cart write 4–6 s. See `docs/perf/` in the shared docs folder.
