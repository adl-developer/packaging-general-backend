# Admin Audit Log Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record every admin-portal operation (who, what, which record, when, outcome, before→after for high-value changes) in an append-only Postgres table with 6-month retention and a super-admin read endpoint.

**Architecture:** A new `audit` Medusa module owns the `audit_log` table (append-only via a DB trigger). One middleware on `/admin/*` and `/auth/user/*` writes an entry after each response; routes enrich it through a per-request context (`req.pgAudit`) with field diffs, deferred after-reads (Medusa core routes) or an action override (explicit events). The admin portal forwards the staff browser's IP/UA and posts export events.

**Tech Stack:** Medusa 2.15 (DML models, MikroORM migrations, scheduled jobs), Express middleware, Jest unit tests (`*.unit.spec.ts` under `__tests__/`), Next.js 16 admin with Vitest.

**Spec:** `docs/superpowers/specs/2026-10-05-admin-audit-log-design.md` (backend repo). Read it first.

## Global Constraints

- Backend paths are relative to `backend/`; admin paths to `admin/`. Both repos: work on `main`, `git pull` first; commit only files you touched (other sessions leave uncommitted work in these trees — never `git add -A`).
- ⚠ Admin repo commits must be AUTHORED `developerpackaginggeneral` (repo-local author is already set — don't override it).
- Do NOT run `medusa develop/start/db:migrate/exec` — ask the user to run migrations.
- Unit tests: `npm run test:unit -- <path>` (backend), `npx vitest run <path>` (admin). Typecheck: `npx tsc --noEmit` in each repo.
- Retention: `AUDIT_LOG_RETENTION_DAYS`, default **183**, clamp minimum **30**. Trigger floor: **30 days**. Purge batch **5 000**. Daily at **03:00 UTC**.
- Payload cap **8 192** bytes serialized; strings truncated at **2 000** chars. Read endpoint `limit` ≤ **200** (default 50).
- Redact keys containing (case-insensitive) `password`, `passwd`, `token`, `secret`, `otp`, `authorization`, `api_key`, `apikey`. NEVER a bare `code` match (no admin body carries a secret code — verified; codes appear only in responses, which are never logged).
- A failed audit write/snapshot NEVER changes the operator's response: catch, `logger.warn`, `Sentry.captureException`.
- No portal UI. Storefront/customer routes (`/store/*`, `/auth/customer/*`) are never recorded.
- No em dashes ("—") in any user-visible string (CSV headers, error messages).

## Review Focus

1. **Middleware order** — Medusa may not run `/admin/*` before route-specific middlewares; every writer must use `ensureAuditContext(req)` (lazy-create) so order never matters. Test: `recordAuditChange` on a bare req creates the context.
2. **Customer credentials on the portal** — `POST /auth/user/emailpass` 200 for a non-staff email must be `actor_type: "non_staff"`, never `staff`. Test in Task 3.
3. **Secret leakage through diffs** — `changes` values pass through the sanitizer too (e.g. a settings object containing an API key). Test in Task 2.
4. **Aborted requests** — client disconnects before finish must still write one entry (status 0) and never two. Test in Task 3.
5. **Edit with stock omitted** — a product edit that omits `stock` must not log "stock 120 → (removed)". Test in Task 4.

---

### Task 1: `audit` module, append-only table, trigger verification

**Files:**
- Create: `src/modules/audit/index.ts`, `src/modules/audit/service.ts`, `src/modules/audit/models/audit-log.ts`, `src/modules/audit/migrations/Migration20261005120000.ts`, `src/modules/audit/types.ts`
- Create: `scripts/verify-audit-trigger.mjs`
- Modify: `medusa-config.ts` (add `{ resolve: "./src/modules/audit" }` next to `./src/modules/order-ops`)
- Test: `src/modules/audit/__tests__/retention.unit.spec.ts`

**Interfaces:**
- Produces: `AUDIT_MODULE = "audit"`; `AuditModuleService` with `record(entry: AuditEntryInput): Promise<void>`, `purgeOlderThan(days: number, batchSize?: number): Promise<number>`, and the generated `listAndCountAuditLogs`.
- Produces (`types.ts`): `AuditEntryInput` = the spec §1 columns minus id/timestamps (`outcome: "success" | "failure"`, `actor_type: "staff" | "non_staff" | "anonymous"`, json columns typed `Record<string, unknown> | unknown[] | null`); `AuditChange = { entity_type: string; entity_id: string | null; field: string; before: unknown; after: unknown }`.
- Produces (`src/modules/audit/retention.ts`, add to Create list): `retentionDays(raw: string | undefined): number`.

- [ ] **Step 1: Failing test** — `retention.unit.spec.ts`: `retentionDays(undefined) === 183`, `("") === 183`, `("abc") === 183`, `("90") === 90`, `("7") === 30`, `("365.9") === 365`.
- [ ] **Step 2:** Run `npm run test:unit -- src/modules/audit` → FAIL (module missing).
- [ ] **Step 3: Model + module.** DML `audit_log`, id prefix `aud`, columns exactly per spec §1 (`model.enum(["success","failure"])`, `model.enum(["staff","non_staff","anonymous"])`, `model.json().nullable()` for `payload`/`changes`/`metadata`, `model.number()` for `status_code`). Indexes: `created_at`, `["actor_id","created_at"]`, `["entity_type","entity_id"]`, `action`. Module pattern = `src/modules/order-ops/index.ts`.
- [ ] **Step 4: Service.** `MedusaService({ AuditLog })`. `record` = `createAuditLogs(entry)`. `purgeOlderThan`: loop — each batch in its own transaction (`@InjectTransactionManager`), run `set local pg_general.audit_purge = 'on'` then `delete from "audit_log" where "id" in (select "id" from "audit_log" where "created_at" < now() - make_interval(days => ?) limit ?)`; sum deleted counts; stop when a batch deletes `< batchSize`. Clamp `days` with `Math.max(30, days)` inside too. No update/delete methods beyond the generated ones (don't call them).
- [ ] **Step 5: Hand-written migration** (mirror `order-ops/migrations/Migration20260703120000.ts` conventions: text id, check-constrained enums, `created_at/updated_at/deleted_at`, `create … if not exists`). Then the trigger:

```sql
create or replace function audit_log_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE'
     and current_setting('pg_general.audit_purge', true) = 'on'
     and old.created_at < now() - interval '30 days' then
    return old;
  end if;
  raise exception 'audit_log is append-only (% refused)', tg_op;
end $$;
drop trigger if exists audit_log_append_only on "audit_log";
create trigger audit_log_append_only before update or delete on "audit_log"
  for each row execute function audit_log_guard();
```
`down()`: drop trigger, function, table.

- [ ] **Step 6:** Implement `retentionDays`; run unit test → PASS. `npx tsc --noEmit` → clean.
- [ ] **Step 7: Trigger verification script** `scripts/verify-audit-trigger.mjs` (plain `pg`, `DATABASE_URL` from `.env`): inside `BEGIN … ROLLBACK`, using savepoints per check, assert: insert ok; `UPDATE` raises; `DELETE` without flag raises; flag on + delete of a fresh row raises; insert a row with `created_at = now() - interval '40 days'`, flag on, delete succeeds. Print `PASS`/`FAIL` per check, exit 1 on any FAIL. Always ROLLBACK.
- [ ] **Step 8:** Ask the user to run `npx medusa db:migrate` locally; then `node scripts/verify-audit-trigger.mjs` → all 5 PASS.
- [ ] **Step 9: Commit** `feat(audit): append-only audit_log module with purge exception`.

### Task 2: Pure helpers — sanitizer, diff, request context

**Files:**
- Create: `src/api/utils/audit/sanitize.ts`, `src/api/utils/audit/context.ts`
- Test: `src/api/utils/audit/__tests__/sanitize.unit.spec.ts`, `src/api/utils/audit/__tests__/context.unit.spec.ts`

**Interfaces:**
- Produces (`sanitize.ts`): `isSecretKey(key: string): boolean`; `sanitizeValue(value: unknown): unknown` (redaction + string truncation, any depth, cycles → `"[circular]"`); `sanitizePayload(body: unknown, files?: unknown): Record<string, unknown> | null` (adds `files: [{name,size,type}]` from multer-style `files`; past 8 192 bytes → `{ truncated: true, keys: string[] }`).
- Produces (`context.ts`):
  ```ts
  type AuditOverride = { action?: string; method?: string; metadata?: Record<string, unknown> }
  type AuditRequestContext = { changes: AuditChange[]; deferred: Array<() => Promise<AuditChange[]>>; override?: AuditOverride; recorded: boolean }
  ensureAuditContext(req: object): AuditRequestContext          // lazily sets req.pgAudit
  diffFields(before: Record<string, unknown> | null, after: Record<string, unknown> | null): { field: string; before: unknown; after: unknown }[]
  recordAuditChange(req: object, input: { entity_type: string; entity_id: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null }): void
  ```
  `diffFields` flattens nested plain objects with dots, compares arrays by `JSON.stringify`, missing key = `undefined`, returns only changed fields, sorted by field. `recordAuditChange` pushes diffs with `before`/`after` passed through `sanitizeValue`.

- [ ] **Step 1: Failing tests.**
  - sanitize: `{ password: "x", nested: { api_key: "k", refresh_token: "t" }, currency_code: "ghs", postal_code: "GA-1", code: "PGEOS15" }` → secrets `"[redacted]"`, the three `*code` keys kept verbatim; a 2 500-char string → 2 000 chars + `"…[truncated]"`; 20 KB body → `{ truncated: true, keys: [...] }`; files `[{ originalname: "a.jpg", size: 10, mimetype: "image/jpeg", buffer: <Buffer> }]` → `files: [{ name: "a.jpg", size: 10, type: "image/jpeg" }]` and no `buffer` anywhere.
  - context: `diffFields({a:1,b:{c:2},d:[1]}, {a:1,b:{c:3},d:[1,2],e:true})` → `[{field:"b.c",before:2,after:3},{field:"d",before:[1],after:[1,2]},{field:"e",before:undefined,after:true}]`; `diffFields(null, {a:1})` → `[{field:"a",before:undefined,after:1}]`; `recordAuditChange` on `{}` creates `pgAudit` (Review Focus 1); a diff of `{ smtp: { api_key: "a" } }` → `{ smtp: { api_key: "b" } }` stores `"[redacted]"` both sides (Review Focus 3); identical before/after pushes nothing.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement both files.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(audit): payload sanitizer, field diff and request context`.

### Task 3: Action table, actor resolution, central recorder, wiring

**Files:**
- Create: `src/api/utils/audit/actions.ts`, `src/api/utils/audit/actor.ts`, `src/api/utils/audit/recorder.ts`
- Modify: `src/api/middlewares.ts` (spread `auditRecorderMiddlewares` FIRST in `routes`)
- Test: `src/api/utils/audit/__tests__/actions.unit.spec.ts`, `…/actor.unit.spec.ts`, `…/recorder.unit.spec.ts`

**Interfaces:**
- Consumes: Task 1 `AuditEntryInput`, `AUDIT_MODULE`; Task 2 `ensureAuditContext`, `sanitizePayload`.
- Produces (`actions.ts`): `AUDIT_ROUTES: { method: string; pattern: string; action: string; entity_type: string | null; entity_param?: string }[]`; `matchAuditRoute(method: string, path: string): { action: string; entity_type: string | null; entity_id: string | null } | null`; `shouldRecord(method: string, path: string): boolean` (true for POST/PUT/PATCH/DELETE under `/admin/` or `/auth/user/`, plus any table entry with method GET; false for everything else incl. `/auth/customer/*`, `/store/*`).
- Produces (`actor.ts`): `type AuditActor = Pick<AuditEntryInput, "actor_type"|"actor_id"|"actor_email"|"actor_name"|"actor_role">`; `resolveAuditActor(req: MedusaRequest): Promise<AuditActor>`; `clearActorCache(): void` (tests).
- Produces (`recorder.ts`): `createAuditRecorder(deps?: { write?(e: AuditEntryInput): Promise<void>; resolveActor?(req): Promise<AuditActor>; report?(err: unknown): void })` → middleware; `auditRecorderMiddlewares: MiddlewareRoute[]` = `[{ matcher: "/admin/*", middlewares: [recorder] }, { matcher: "/auth/user/*", middlewares: [recorder] }]`; pure `buildAuditEntry(input): AuditEntryInput`.

Action names (patterns use `:param`; entity id from `entity_param`, default `id`):

| Pattern (method) | action | entity_type |
|---|---|---|
| `/admin/pg/products` POST | `product.create` | product |
| `/admin/pg/products/:id` POST | `product.update` | product |
| `/admin/pg/products/:id/delete` POST | `product.delete` | product |
| `/admin/pg/categories` POST · `/:id` POST/DELETE · `/:id/move` POST | `category.create/update/delete/move` | category |
| `/admin/pg/inventory/:variantId/stock` POST | `inventory.stock_adjust` | variant |
| `/admin/pg/inventory/:variantId/threshold` PATCH | `inventory.threshold_set` | variant |
| `/admin/pg/inventory/product/:productId/threshold` PATCH | `inventory.product_threshold_set` | product |
| `/admin/pg/inventory/:variantId/reserve` POST | `reservation.create` | variant |
| `/admin/pg/reservations/:id` DELETE · `/:id/fulfill` POST | `reservation.release/fulfill` | reservation |
| `/admin/pg/orders/:id/{claim,stage,notes,cancel,refund,delivery}` | `order.claim/stage_change/note/cancel/refund/delivery_update` | order |
| `/admin/pg/orders/:id/receipt/email` POST | `order.receipt_email` | order |
| `/admin/pg/users/:id` PATCH/DELETE · `/:id/role` PATCH | `user.update/delete/role_change` | user |
| `/admin/pg/users/invites` POST · `/invites/:id` DELETE · `/:id/resend` POST | `invite.create/delete/resend` | invite |
| `/admin/pg/settings/{platform,business-location,site-content}` POST | `settings.platform/business_location/site_content` | store |
| `/admin/pg/audit/events` POST | `audit.event` | null |
| `/admin/pg/audit-log` GET | `audit_log.read` | null |
| `/admin/stores/:id` POST | `store.update` | store |
| `/admin/promotions` POST · `/:id` POST/DELETE | `promotion.create/update/delete` | promotion |
| `/admin/campaigns` POST · `/:id` POST/DELETE | `campaign.create/update/delete` | campaign |
| `/admin/uploads` POST | `upload.create` | null |
| `/admin/invites/accept` POST | `invite.accept` | null |
| `/auth/user/emailpass` POST | `auth.sign_in` | null |
| `/auth/user/emailpass/register` POST | `auth.register` | null |
| `/auth/user/emailpass/reset-password` POST | `auth.password_reset_request` | null |
| `/auth/user/emailpass/update` POST | `auth.password_update` | null |

Verify every exported mutating method in each listed route file matches the table (read the file); the guard test enforces it.

- [ ] **Step 1: Failing tests.**
  - actions: `matchAuditRoute("POST","/admin/pg/products/prod_1")` → `{action:"product.update",entity_type:"product",entity_id:"prod_1"}`; `/admin/pg/products/prod_1/delete` → `product.delete` (not update); unmapped `POST /admin/pg/new-thing` → `null` and `shouldRecord` true; `shouldRecord("POST","/auth/customer/emailpass")` false; `shouldRecord("GET","/admin/pg/orders")` false; `shouldRecord("GET","/admin/pg/audit-log")` true. **Guard test:** glob `src/api/admin/**/route.ts`, regex out `export const (POST|PUT|PATCH|DELETE)` / `export async function (…)`, convert the folder path to a pattern (`[id]` → `:id`), assert each has an `AUDIT_ROUTES` entry.
  - actor (stub `req.scope.resolve(QUERY).graph`): staff request with `auth_context.actor_id` → `staff` with snapshot email/name/role (role via `resolveRole` + `SUPER_ADMIN_EMAILS`); second call within 60 s hits cache (graph called once); `POST /auth/user/emailpass` body `{email:"Shopper@x.com"}` with no matching user → `non_staff`, `actor_email: "shopper@x.com"` (Review Focus 2); `reset-password` uses `identifier`; `/auth/user/emailpass/update` with `Authorization: Bearer <jwt>` whose unverified payload has `entity_id` → that email; nothing usable → `anonymous`.
  - recorder (fake req/res EventEmitters, injected `write`): POST then `finish` with 201 → one entry `outcome:"success"`, `status_code:201`, `ip` from `x-pg-client-ip`, `user_agent` from `x-pg-client-ua`, `peer_ip` = first `x-forwarded-for`, `request_id` from `x-request-id`, path without query string; 409 → `failure`; `close` without `finish` → one entry `status_code: 0` (Review Focus 4: then `finish` firing afterwards adds no second entry); `write` rejecting → response untouched and `report` called; `GET /admin/pg/orders` → `next()` called, no listener; `ctx.override.action` replaces the table action and `override.method` replaces method; deferred functions run only when status < 400 and their changes are appended; a throwing deferred still writes the entry without them.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Recorder: `if (!shouldRecord(...)) return next()`; `ensureAuditContext(req)`; attach `res.once("finish")` and `res.once("close")`; a `ctx.recorded` flag guarantees one write; build entry → `void Promise.resolve().then(write).catch(report)`. Default `write` resolves `AUDIT_MODULE` from `req.scope` and calls `record`; default `report` = `logger.warn` + `Sentry.captureException`. Payload = `sanitizePayload(req.body, req.files)`.
- [ ] **Step 4:** Wire `...auditRecorderMiddlewares` as the first spread in `src/api/middlewares.ts` `routes`.
- [ ] **Step 5:** Run unit tests → PASS; `npx tsc --noEmit` clean.
- [ ] **Step 6: Commit** `feat(audit): central recorder on admin and staff-auth routes`.

### Task 4: Before → after on our admin routes

**Files:**
- Create: `src/api/admin/pg/products/product-audit.ts`; Test: `src/api/admin/pg/products/__tests__/product-audit.unit.spec.ts`
- Modify: `src/api/admin/pg/products/route.ts`, `products/[id]/route.ts`, `products/[id]/delete/route.ts`, `inventory/[variantId]/stock/route.ts`, `inventory/[variantId]/threshold/route.ts`, `inventory/product/[productId]/threshold/route.ts`, `inventory/resolve.ts` (`setThreshold`), `users/[id]/role/route.ts`, `users/[id]/route.ts`, `users/invites/route.ts`, `users/invites/[id]/route.ts`, `settings/platform/route.ts`, `settings/business-location/route.ts`, `settings/site-content/route.ts`
- Test: extend `inventory/__tests__` for `setThreshold`'s return value

**Interfaces:**
- Consumes: `recordAuditChange` (Task 2).
- Produces: `productAuditViews(current: ProductFormPayload | null, form: ProductFormPayload | null): { before: Record<string, unknown> | null; after: Record<string, unknown> | null }` — view = `{ title, status, category, moq, tiers, variants: { [sku]: { price, weight, stock } } }` built from `form.variants` (both `VariantInput` and `VariantInputV2` carry `sku/price/weight/stock`); a key whose value is `undefined` is omitted; when `form` omits `stock` for a SKU, that SKU's `stock` is dropped from `before` too (Review Focus 5).
- Changes `setThreshold(...)` return type `Promise<void>` → `Promise<{ previous: number | null }>` (previous = numeric `metadata.low_stock_threshold` or null). Existing callers ignore it.

Call `recordAuditChange` only after the write succeeded, at these points (variable names from the current files):

| Route | before | after |
|---|---|---|
| products POST | `null` | `productAuditViews(null, form).after` (entity_id `product.id`) |
| products/[id] POST | `productAuditViews(current, form)` | (same call) |
| products/[id]/delete | `{ title: products[0].title }` | `null` |
| stock POST | `{ stocked_quantity: level?.stocked_quantity ?? 0 }` | `{ stocked_quantity: stockedQuantity }` (entity variant) |
| variant threshold PATCH | `{ threshold: previous }` | `{ threshold }` |
| product threshold PATCH | per variant: one `recordAuditChange` per applied variant (entity variant) | |
| role PATCH | read target once unconditionally (`["id","email","metadata"]`), `{ role: resolveRole(...) }` | `{ role: nextRole }` |
| users PATCH | widen `targets` fields to `["id","first_name","last_name"]` | `{ first_name, last_name }` from `user` |
| users DELETE | `{ email: target.email, role: targetRole }` | `null` |
| invites POST | `null` | `{ email, role }` (entity_id `invite.id`) |
| invites/[id] DELETE | `{ email: invite.email }` | `null` |
| settings/platform POST | `{ levies: rate.metadata?.levies, platform_fee, delivery_quote, delivery_area }` (store keys only when that branch ran) | the values written |
| business-location POST | `{ business_location: store.metadata[BUSINESS_LOCATION_KEY] }` | `{ business_location: parsed.data }` |
| site-content POST | the `update` keys picked from `store.metadata` | `update` |

- [ ] **Step 1: Failing tests** — `product-audit.unit.spec.ts`: price 12→15 on SKU `A` shows only `variants.A.price`; form omitting `stock` → no stock field in either view; `(null, form)` → before null; tiers change shows `tiers`. `setThreshold` returns `{ previous: 50 }` when metadata had 50, `{ previous: null }` when `""`/absent.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement helper, `setThreshold` return, and the route calls. **Step 4:** Run all backend unit tests (`npm run test:unit`) → PASS (existing route tests must still pass); `npx tsc --noEmit` clean.
- [ ] **Step 5: Commit** `feat(audit): before/after on products, stock, users and settings`.

### Task 5: Snapshots for Medusa core routes (banner, promotions)

**Files:**
- Create: `src/api/utils/audit/core-snapshots.ts`; Test: `src/api/utils/audit/__tests__/core-snapshots.unit.spec.ts`
- Modify: `src/api/middlewares.ts` (spread `auditSnapshotMiddlewares` right after `auditRecorderMiddlewares`)

**Interfaces:**
- Produces: `auditSnapshotMiddlewares: MiddlewareRoute[]` for `/admin/stores/:id` (POST) and `/admin/promotions/:id` (POST, DELETE); `createSnapshotMiddleware(opts: { entity_type: string; load(req, id: string): Promise<Record<string, unknown> | null> })`.
- Behavior: before `next()`, `before = await load(...)` (a failed load → skip, call `next()`); push onto `ensureAuditContext(req).deferred` a function that re-loads (`null` for DELETE) and returns `diffFields`-based `AuditChange[]`. Store loader: `query.graph` `store` `["id","metadata"]` → `metadata` (same as `merge-store-metadata.ts` `loadStoreMetadata`). Promotion loader: `query.graph` `promotion` fields `["id","code","status","type","is_automatic","application_method.type","application_method.value","application_method.target_type","application_method.allocation"]` → flattened view.

- [ ] **Step 1: Failing tests** — stub `load`: before `{a:1}`, after `{a:2}` → deferred yields `[{entity_type:"store",entity_id:"store_1",field:"a",before:1,after:2}]`; `load` throws → `next()` still called, no deferred pushed; DELETE → after `null`.
- [ ] **Step 2–4:** FAIL → implement + wire → PASS, typecheck clean.
- [ ] **Step 5: Commit** `feat(audit): before/after for promo banner and promotions`.

### Task 6: Explicit events route and super-admin read endpoint

**Files:**
- Create: `src/api/admin/pg/audit/events/route.ts`, `src/api/admin/pg/audit-log/route.ts`, `src/api/admin/pg/audit-log/query.ts`
- Test: `src/api/admin/pg/audit-log/__tests__/query.unit.spec.ts`, `src/api/admin/pg/audit/events/__tests__/route.unit.spec.ts`

**Interfaces:**
- Consumes: `ensureAuditContext`, `sanitizeValue`, `resolveActorRole` (`pg/helpers.ts`), `AUDIT_MODULE`.
- Produces: `POST /admin/pg/audit/events` body `{ action: "orders.export" | "customers.export"; metadata?: Record<string, unknown> }` (zod) → sets `ctx.override = { action, method: "EVENT", metadata: sanitizeValue(metadata) }` → 204; unknown action → 400.
- Produces: `parseAuditQuery(q: Record<string, unknown>): { filters: Record<string, unknown>; limit: number; offset: number; format: "json" | "csv" }` (filters: `actor_id`, `actor_email` lower-cased, `action`, `entity_type`, `entity_id`, `outcome`, `created_at: { $gte: from, $lte: to }` from ISO dates; invalid date → ignored; `limit` default 50, max 200; `offset` ≥ 0); `auditCsv(rows: AuditLogRow[]): string` (columns: `created_at, actor_email, actor_role, actor_type, action, outcome, status_code, entity_type, entity_id, ip, changes`; any cell starting `= + - @` prefixed with `'`; RFC 4180 quoting).
- `GET /admin/pg/audit-log`: `resolveActorRole` → not `"super-admin"` → 403 `{ message: "Only a Super Admin can read the audit log." }`; else `listAndCountAuditLogs(filters, { take, skip, order: { created_at: "DESC" } })` → JSON `{ entries, count, limit, offset }` or `text/csv` attachment `audit-log-YYYY-MM-DD.csv`; sets `ctx.override = { action: format === "csv" ? "audit_log.export" : "audit_log.read", metadata: { filters } }`.

- [ ] **Step 1: Failing tests** — `parseAuditQuery({limit:"999"}).limit === 200`; `from`/`to` map to `$gte`/`$lte` Dates; bad date ignored; `auditCsv` guards `=HYPERLINK(...)` → `'=HYPERLINK(...)`; events route sets override and 204; bad action 400.
- [ ] **Step 2–4:** FAIL → implement → PASS; typecheck clean.
- [ ] **Step 5: Commit** `feat(audit): export events and super-admin audit-log endpoint`.

### Task 7: Daily retention purge

**Files:**
- Create: `src/jobs/audit-log-purge.ts`; Test: `src/jobs/__tests__/audit-log-purge.unit.spec.ts`

**Interfaces:**
- Consumes: `retentionDays`, `AuditModuleService.purgeOlderThan`.
- Produces: `export default async function purgeAuditLog(container: MedusaContainer)`; `export const config = { name: "audit-log-purge", schedule: "0 3 * * *" }` (shape = `src/jobs/stock-alerts.ts`).

- [ ] **Step 1: Failing test** — stub container: `AUDIT_LOG_RETENTION_DAYS="7"` → `purgeOlderThan(30)`; unset → `183`; purge throwing → logged via `logger.error`, job does not throw; logs `audit-log-purge: removed N entries older than D days`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(audit): daily 6-month retention purge`.

### Task 8: Admin portal — client context headers and export events

**Files (admin repo):**
- Create: `src/lib/client-context.ts`, `src/lib/audit-event.ts`
- Modify: `src/lib/medusa-admin.ts` (`adminFetch` headers), `src/lib/auth/actions.ts` (the 8 raw backend fetches: L50, L192, L206, L245, L287, L344, L442, L475), `src/app/(portal)/orders/export/route.ts`, `src/app/(portal)/customers/export/route.ts`
- Test: `src/lib/__tests__/client-context.spec.ts`, `src/lib/__tests__/audit-event.spec.ts`

**Interfaces:**
- Produces: `clientContextHeaders(): Promise<Record<string, string>>` — reads `await headers()` from `next/headers`; `x-pg-client-ip` = first trimmed `x-forwarded-for` entry, else `x-real-ip`; `x-pg-client-ua` = `user-agent` (≤ 512 chars); any throw (no request scope) → `{}`. Merged into `adminFetch` headers BEFORE `init.headers` (caller can't be overridden accidentally, Authorization stays last).
- Produces: `recordAuditEvent(action: "orders.export" | "customers.export", metadata: Record<string, unknown>): Promise<void>` — `adminFetch("/admin/pg/audit/events", { method: "POST", body: JSON.stringify({ action, metadata }) })`; on error: `unstable_rethrow(err)` then `console.warn` and resolve.
- Export routes: after rows are loaded, before `return new Response(...)`: orders → `recordAuditEvent("orders.export", { filters, rows: rows.length, truncated })`; customers → `recordAuditEvent("customers.export", { filters: { start, end }, rows: <row count> })`.

- [ ] **Step 1: Failing tests** (vitest, `vi.mock("next/headers")`): `x-forwarded-for: "41.1.1.1, 10.0.0.1"` → `x-pg-client-ip: "41.1.1.1"`; `headers()` throwing → `{}`; `recordAuditEvent` posts the right body; a rejected `adminFetch` (plain Error) resolves without throwing.
- [ ] **Step 2–4:** FAIL → implement → PASS; `npx tsc --noEmit` and `npx vitest run` (whole suite) green.
- [ ] **Step 5: Commit** (admin repo, author check) `feat(audit): forward client IP/UA and record CSV exports`.

### Task 9: End-to-end verification, deploy, memory

- [ ] **Step 1:** Local: user runs backend dev server + migration; sign in to the portal locally, edit a product price, adjust stock, change the promo banner, export orders CSV, fail one sign-in. Then `GET /admin/pg/audit-log?limit=20` as super admin → entries with correct actors, `ip` = browser IP, `changes` showing the price and banner diffs; as an admin-role user → 403.
- [ ] **Step 2:** Run `node scripts/verify-audit-trigger.mjs` again → all PASS.
- [ ] **Step 3:** Push backend `main` (Render deploys; pre-deploy runs the migration). Verify on prod: one harmless change, read it back via the endpoint. Then deploy admin (author `developerpackaginggeneral`) and confirm an export creates an `orders.export` entry.
- [ ] **Step 4:** Add memory `admin-audit-log.md` (+ `MEMORY.md` line, `progress-log.md` entry): table/module names, append-only trigger + purge flag, retention env, read endpoint, the non_staff sign-in signal, "new mutating routes need an `AUDIT_ROUTES` entry (guard test enforces)".
