# Admin Audit Log — Design

**Date:** 2026-10-05 · **Status:** approved in chat, pending spec review
**Repos:** backend (all storage, capture, read API, purge) · admin (client-context headers, export events)

## Intent

Record every operation performed through the admin portal: who did it, what they did,
to which record, when, and whether it succeeded. The log exists so that when the client
asks "who changed this?" or "who downloaded our customer list?", we can answer from a
query in minutes. A portal screen is **out of scope** for now; a super-admin-only read
endpoint is enough to answer questions and is the seam a screen will use later.

### Decisions already made (user, 2026-10-05)

- **Scope B:** all admin mutations + staff sign-ins (incl. failures) + password resets +
  CSV exports + receipt emails. Ordinary page views / reads are NOT logged.
- **Approach C:** one central recorder (completeness) + before→after snapshots on the
  high-value changes (prices, stock, roles, settings, banner, promotions).
- **Retention: 6 months** ("for now") — entries older than that are purged daily.
- Admin portal only; storefront customer activity is never logged.
- Append-only; a failed log write must never fail or slow the operator's action;
  secrets are never stored.
- The existing per-order `order_activity` (Activity History tab) stays as is.

### Sizing (measured on prod 2026-10-05)

Prod DB is 24 MB on a 1 GB Render disk. An entry averages ~1–2 KB incl. indexes;
realistic admin activity (~50–200 entries/day) is ~25–100 MB/year, and 6-month retention
caps the table at roughly half of that. No new service, no new cost.

## 1. Storage — `src/modules/audit`

New Medusa module (`AUDIT_MODULE = "audit"`), registered in `medusa-config.ts`, following
the `order-ops` module's layout (`index.ts`, `service.ts`, `models/`, `migrations/`).

Model `audit_log` (DML, id prefix `aud`):

| Column | Type | Notes |
|---|---|---|
| `action` | text | Readable name, e.g. `product.update`, `auth.sign_in` (§3) |
| `outcome` | enum `success \| failure` | `success` = 2xx/3xx |
| `status_code` | number | HTTP status returned |
| `method` | text | `POST` / `PUT` / `PATCH` / `DELETE` / `EVENT` (§5) |
| `path` | text | Path without query string |
| `entity_type` | text, nullable | e.g. `product`, `variant`, `user`, `store` |
| `entity_id` | text, nullable | From route params (`:id`, `:variantId`, `:productId`) |
| `actor_type` | enum `staff \| non_staff \| anonymous` | §4 |
| `actor_id` | text, nullable | Medusa user id |
| `actor_email` | text, nullable | Snapshot at write time |
| `actor_name` | text, nullable | Snapshot at write time |
| `actor_role` | text, nullable | Effective role (`resolveRole`) at write time |
| `ip` | text, nullable | Client IP (§6) |
| `peer_ip` | text, nullable | The direct caller's IP (normally the portal's server) |
| `user_agent` | text, nullable | Client UA (§6) |
| `request_id` | text, nullable | `x-request-id` if present |
| `payload` | json, nullable | Sanitized request body (§7) |
| `changes` | json, nullable | `[{entity_type, entity_id, field, before, after}]` (§8) |
| `metadata` | json, nullable | Extra context (query filters for exports, row counts) |

Indexes: `created_at`, `(actor_id, created_at)`, `(entity_type, entity_id)`, `action`.

**Append-only, enforced in Postgres.** The migration adds a `BEFORE UPDATE OR DELETE`
trigger on `audit_log` that raises an exception, with one exception for the purge (§9):
DELETE is allowed only when the transaction has set
`SET LOCAL pg_general.audit_purge = 'on'` (read with
`current_setting('pg_general.audit_purge', true)`; deliberately not named `pgaudit.*`,
which belongs to the Postgres extension of that name) **and** the row's `created_at` is older than
30 days (a hard floor, so even a misconfigured purge can't wipe recent history).
UPDATE is always refused. The service exposes `record()` (insert) and `list()` (read) —
no update or delete methods — plus `purgeOlderThan()` used only by the job.

## 2. Capture — the central recorder

`src/api/utils/audit/recorder.ts`, wired in `src/api/middlewares.ts` as the **first**
middleware on:

- `/admin/*` for `POST | PUT | PATCH | DELETE` — our `/admin/pg/*` routes AND Medusa's
  own routes the portal uses (`/admin/stores`, `/admin/promotions`, `/admin/campaigns`,
  `/admin/uploads`).
- `/auth/user/*` for `POST` — staff sign-in, register (invite accept), reset-password
  request, password update.

`/auth/customer/*` and `/store/*` are never matched.

Mechanics: the middleware attaches `req.pgAudit = { startedAt, changes: [], context }`
and registers `res.on("finish")`. On finish it builds the entry (actor from
`req.auth_context`, which Medusa's `authenticate` has populated by then; status from
`res.statusCode`) and calls `auditService.record()` **without awaiting it in the
request path**. Any error is caught, logged via the Medusa logger and sent to Sentry —
never rethrown. Requests aborted before a response (`close` without `finish`) are
recorded with `status_code = 0`, `outcome = failure`.

Accepted trade-off: an entry can be lost if the process dies between the response
and the insert (milliseconds). Writing before the response would add latency to every
admin action and still couldn't record the final status.

## 3. Action naming

`src/api/utils/audit/actions.ts` — a table of `{ method, pattern, action, entity_type }`
covering every mutating admin route (e.g. `POST /admin/pg/products/:id` →
`product.update`, `POST /admin/pg/users/:id/role` → `user.role_change`,
`POST /auth/user/emailpass` → `auth.sign_in`). An unmapped request is still recorded,
with `action = "<METHOD> <path>"`, so new routes are never silently missed.

Guard test: walks `src/api/admin/**/route.ts`, collects every exported
`POST/PUT/PATCH/DELETE`, and fails if any has no entry in the table.

## 4. Actors and sign-ins

- Authenticated admin request → `actor_type = staff`; user row fetched by
  `auth_context.actor_id` for email/name/metadata, role via `resolveRole` (with
  `SUPER_ADMIN_EMAILS`). Cached in-process for 60 s per user id to avoid a query per
  action; the cache is only a snapshot source, never an auth decision.
- `/auth/user/*` requests have no `auth_context`. The actor is the submitted email
  (`email` or `identifier` field), looked up against `user` rows:
  match → `staff`, no match → `non_staff`. ⚠ Medusa's `POST /auth/user/emailpass`
  answers 200 for ANY emailpass identity, customers included (see
  `admin/src/lib/auth/staff-token.ts`) — so `auth.sign_in` + `success` + `non_staff`
  is the "customer credentials tried on the portal" signal, not a staff login.
- No identifiable actor → `anonymous`.

## 5. Explicit events (exports)

The Orders and Customers CSV exports are built in the admin portal by paging through
backend GETs, which the recorder doesn't see. New route
`POST /admin/pg/audit/events` (authenticated staff) accepts
`{ action: "orders.export" | "customers.export", metadata: { filters } }` from an
allow-list and records it with `method = "EVENT"`. The two admin export route handlers
(`admin/src/app/(portal)/{orders,customers}/export/route.ts`) call it once before
returning the file; a failure to record is logged and does not block the export. The
route doesn't write its own row: it sets an override (action, `method = "EVENT"`,
metadata) on the request's audit context and the central recorder writes the single
entry, so the event is never double-logged.

## 6. Client IP and user agent

Portal → backend calls originate on the portal's server, so the backend's peer is
Vercel, not the staff browser. `adminFetch` (`admin/src/lib/medusa-admin.ts`) and the
raw `fetch` calls in `admin/src/lib/auth/actions.ts` forward
`x-pg-client-ip` (first `x-forwarded-for` entry of the incoming request) and
`x-pg-client-ua` from Next's `headers()`. The backend stores those as `ip` /
`user_agent` and the actual peer (first `x-forwarded-for` at Render) as `peer_ip`.
These headers are caller-asserted — anyone holding a staff token could set them — so
`peer_ip` is always kept alongside; the spec doesn't pretend `ip` is proof.

## 7. Payload sanitization

`src/api/utils/audit/sanitize.ts` (pure):

- Keys containing `password`, `passwd`, `token`, `secret`, `otp`, `authorization` or
  `api_key`/`apikey` (case-insensitive), plus the exact rider/pickup confirmation-code
  keys the delivery routes accept (named in the plan after reading those routes) →
  `"[redacted]"`, at any depth. A bare `/code/` match is deliberately NOT used: it would
  blank `currency_code`, `postal_code`, `country_code` and promotion codes, which are
  exactly what a settings or promotion audit needs to show.
- Multipart uploads → `{ files: [{ name, size, type }] }`, never bytes.
- Strings > 2 000 chars truncated with a marker; whole payload capped at 8 KB
  (serialized), replaced by `{ truncated: true, keys: [...] }` past the cap.

## 8. Before → after snapshots

Helper `recordAuditChange(req, { entity_type, entity_id, before, after })` in
`src/api/utils/audit/changes.ts` diffs two plain objects (pure `diffFields`, nested keys
flattened with dots, arrays compared by JSON) and pushes only the changed fields onto
`req.pgAudit.changes`; the recorder writes them with the entry. Values pass through
the same sanitizer.

Routes that call it:

| Change | Route(s) | Before / after |
|---|---|---|
| Product prices, tiers, variants | `POST /admin/pg/products/:id` | variant prices (GHS), weights, SKUs, `metadata.tiers`, status, title |
| Product create / delete | `POST /admin/pg/products`, `…/:id/delete` | after-only / before-only summary |
| Stock & thresholds | `…/inventory/:variantId/stock`, `…/:variantId/threshold`, `…/product/:productId/threshold` | stocked qty, threshold |
| Roles & users | `…/users/:id/role`, `…/users/:id`, invites | role, name, email; deleted user summary |
| Settings | `…/settings/platform`, `…/settings/business-location`, `…/settings/site-content` | the stored values the form writes |
| Promo banner | `POST /admin/stores/:id` (Medusa core) | `store.metadata` banner keys — snapshot taken in a pre-middleware alongside the existing `merge-store-metadata`, after re-read on finish |
| Promotions | `POST /admin/promotions/:id`, `DELETE /admin/promotions/:id` (core) | promotion code, status, value, rules — pre-middleware snapshot, re-read on finish |

Snapshot failures never block the action: a failed "before" read just records the
entry without `changes`.

## 9. Retention — 6 months

Scheduled job `src/jobs/audit-log-purge.ts`, daily at 03:00 UTC: in one transaction,
`SET LOCAL pg_general.audit_purge = 'on'` then delete rows with
`created_at < now() - AUDIT_LOG_RETENTION_DAYS days`. `AUDIT_LOG_RETENTION_DAYS`
defaults to **183**; values below 30 are clamped to 30 (matching the trigger floor).
Deletes in batches of 5 000 so the first run after a long gap can't hold a long lock.
Logs the count removed. Changing the retention later is an env var, not a code change.

## 10. Reading the log

`GET /admin/pg/audit-log` — **super-admin only, enforced on the API** (403 otherwise;
this is the second real permission check after cancel/refund, per `roles.ts`).
Query: `actor_id`, `actor_email`, `action`, `entity_type`, `entity_id`, `outcome`,
`from`, `to`, `limit` (≤ 200), `offset`. Newest first. `format=csv` streams the same
filtered result as CSV, with cells starting `= + - @` prefixed by `'` (spreadsheet
formula injection: actor emails and payload values are user-controlled). Reading the log is itself recorded (`audit_log.read` /
`audit_log.export`) — the one read that is logged.

## 11. Testing

Unit (backend, jest):
- sanitize: redaction at depth, upload summarization, truncation and 8 KB cap.
- diffFields: changed/unchanged/added/removed keys, nested paths, arrays.
- actions table: guard test over all mutating admin routes; name resolution incl.
  unmapped fallback.
- recorder: builds the right entry from a fake req/res; a throwing `record()` never
  affects the response; aborted request → status 0; customer paths not matched.
- actor resolution for `/auth/user/*`: staff / non_staff / anonymous.
- purge: retention clamp; batch loop stops when a batch comes back short.
- read route: 403 for admin / order-manager, filters map to the query.

Integration (backend, against the local DB): the trigger refuses UPDATE, refuses DELETE
without the flag, refuses DELETE of a < 30-day row even with the flag, and allows the
purge path.

Admin (vitest): `adminFetch` forwards the two client-context headers; export handlers
post the event and still export when that call fails.

## 12. Rollout

1. Backend: deploy; the user runs the migration (Render pre-deploy does
   `medusa db:migrate`). Recorder works immediately with peer IPs only.
2. Admin: deploy (client-context headers + export events). Order matters only in that
   the admin's event POST 404s harmlessly against an old backend — the call is
   non-blocking.
3. Verify on prod: sign in, make one harmless change, read it back via
   `GET /admin/pg/audit-log`.

## Out of scope

Portal screen for the log; archiving purged rows to R2; logging storefront/customer
activity; logging background jobs, subscribers and webhooks (Yango, Arkesel, Paystack)
as actors; tamper-evidence beyond the trigger (hash chaining).
