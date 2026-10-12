import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ORDER_OPS_MODULE } from "../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../modules/order-ops/service"
import {
  checkoutDetailsOf,
  codeInput,
  CHECKOUT_CONTACT_FIELDS,
  checkoutContactOf,
  ensureCustomerCodes,
  type CheckoutDetails,
  type CheckoutSource,
} from "./codes"
import { foldCustomersByEmail } from "./fold"

/**
 * Customers, with a real per-customer order count, for the admin Customers
 * screen (Figma 3847:20531).
 *
 * ⚠ ONE ROW PER EMAIL. Medusa keeps a guest-checkout placeholder record
 * (`has_account: false`) beside the registered record for the same email and
 * never merges them, so the raw scan lists the same person twice. Rows are
 * folded by email in `fold.ts` (registered record = identity, order counts
 * summed); `total_customers` / `registered_customers` count PEOPLE, not
 * records, whenever the scan was complete enough to know.
 *
 * `GET /admin/customers` cannot supply the count itself: its field allowlist
 * (`@medusajs/medusa`'s `api/admin/customers/query-config.ts`) does not
 * include `orders`. A genuine `orders` list relation DOES exist on the
 * Customer entity (`@medusajs/link-modules`'s readonly `order-customer`
 * link — the same mechanism behind `order.customer` used in
 * `../orders/[id]/order-detail.ts`), but the admin route's allowlist is only
 * enforced when the `rbac_filter_fields` feature flag is on, which it is not
 * in this project's `medusa-config.ts`. Relying on that gap to smuggle
 * `fields=*orders` through would be exploiting an implementation detail, not
 * a documented surface — it could silently stop working on any Medusa
 * upgrade. So, same as `dashboard/route.ts` and `orders-ops/route.ts`: one
 * `query.graph` aggregate here instead.
 *
 * The order scan is filtered to just the customer ids on this page (not a
 * blind newest-N global scan) so a customer with only old orders can't be
 * undercounted just because other customers were more active recently.
 * `counts_sampled` goes true only if THAT filtered scan itself hit its cap.
 *
 * Cancelled orders are excluded from the count, matching `dashboard/route.ts`
 * (excludes them from `total_revenue`) and `inventory/aggregate.ts` (excludes
 * them from stock consumption) — the client's 2026-07-25 decision that a
 * cancelled order doesn't count toward aggregates applies here too. Without
 * this, a customer whose only 3 orders were all cancelled would read
 * "Orders: 3", indistinguishable from 3 genuine orders — the same kind of
 * plausible-looking wrong number the missing-count case guards against, just
 * via over-count instead of under-count.
 *
 * Per-customer detail (addresses, lifetime stats, order history) lives in the
 * sibling `[id]/route.ts`, fetched on demand when a row is opened — it is not
 * folded in here, where it would be paid for on every row of every load.
 *
 * ── The date range (`?start=`/`?end=`, YYYY-MM-DD) ────────────────────────
 * Scopes the LIST to customers CREATED in that window — "who joined between
 * these dates" — which is what the admin's date-filter bar drives. It is
 * applied to all three whole-dataset figures (`total_customers`,
 * `registered_customers`, and the scan behind `customers`) so the caption can
 * never describe a different scope from the rows underneath it.
 *
 * ⚠ It deliberately does NOT scope the `orders` column, which stays a LIFETIME
 * count. Two reasons: an operator asking "who joined last month" still wants
 * to know whether those people have ever bought anything, and a range-scoped
 * count would read identically to a lifetime one while meaning something
 * completely different. The admin screen labels the column accordingly — if
 * that ever changes, change it in both places or the number starts lying.
 */
const CUSTOMER_SCAN_CAP = 1000
const ORDER_SCAN_CAP = 5000

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  // start/end live in the admin's URL, so an operator can hand-edit them —
  // validate before they reach the DB layer, or a typo surfaces as "Could not
  // reach the commerce backend", wrongly blaming the backend for a bad URL.
  // Same contract and same wording as `../inventory/route.ts`.
  const rawStart = typeof req.query.start === "string" ? req.query.start : undefined
  const rawEnd = typeof req.query.end === "string" ? req.query.end : undefined
  if (rawStart !== undefined && !isIsoDate(rawStart)) {
    res.status(400).json({
      message: `"start" must be a date in YYYY-MM-DD format, got "${rawStart}".`,
    })
    return
  }
  if (rawEnd !== undefined && !isIsoDate(rawEnd)) {
    res.status(400).json({
      message: `"end" must be a date in YYYY-MM-DD format, got "${rawEnd}".`,
    })
    return
  }

  // One filter object, reused by all three customer queries below — building
  // it twice is how the caption ends up describing a different window from
  // the rows.
  const rangeFilter: Record<string, unknown> = {}
  if (rawStart || rawEnd) {
    const createdAt: Record<string, string> = {}
    // End is INCLUSIVE of its whole day: an operator picking 30 Sep expects
    // customers who joined that afternoon to be in the window.
    if (rawStart) createdAt.$gte = `${rawStart}T00:00:00.000Z`
    if (rawEnd) createdAt.$lte = `${rawEnd}T23:59:59.999Z`
    rangeFilter.created_at = createdAt
  }

  const { data: customers, metadata: customerMeta } = await query.graph({
    entity: "customer",
    ...(Object.keys(rangeFilter).length ? { filters: rangeFilter } : {}),
    fields: [
      "id",
      "email",
      "first_name",
      "last_name",
      "phone",
      "company_name",
      // Medusa sets this false for a customer record created by a guest
      // checkout and true once that person registers — the Account column.
      "has_account",
    ],
    pagination: {
      skip: 0,
      take: CUSTOMER_SCAN_CAP,
      order: { created_at: "DESC" },
    },
  })

  // A COUNT, not a second row fetch: `take: 1` loads one row and reads the
  // metadata total. Needed because the caption can no longer say "N
  // registered customers" — this list has always contained guest-checkout
  // records too (a customer row is created for a guest order), and now that
  // the Account column makes that visible the header has to be honest about
  // the split rather than labelling the whole total "registered".
  const { metadata: registeredMeta } = await query.graph({
    entity: "customer",
    fields: ["id"],
    filters: { ...rangeFilter, has_account: true },
    pagination: { skip: 0, take: 1 },
  })

  const { data: orders, metadata: orderMeta } = customers.length
    ? await query.graph({
        entity: "order",
        fields: [
          "id",
          "customer_id",
          "status",
          // Also the name / phone fallback for guest records (./codes.ts).
          ...CHECKOUT_CONTACT_FIELDS,
        ],
        filters: { customer_id: customers.map((c) => c.id) },
        pagination: {
          skip: 0,
          take: ORDER_SCAN_CAP,
          order: { created_at: "DESC" },
        },
      })
    : {
        data: [] as {
          id: string
          customer_id: string | null
          status: string
          metadata?: Record<string, unknown> | null
        }[],
        metadata: undefined,
      }

  // `orderMeta.count` (used for `counts_sampled` below) is the count of ALL
  // matching orders the scan saw, cancelled included — the cap is spent
  // before the cancelled ones are discarded, same as `dashboard/route.ts`'s
  // REVENUE_SCAN_CAP. That's the right thing for the flag to mean: it must
  // answer "did the scan see every order for these customers", not "did the
  // scan see every order that ended up counted" — a cap reached mostly on
  // cancelled orders would otherwise hide a real truncation of the orders
  // that DO count.
  const orderCounts = new Map<string, number>()
  // The company / contact person typed at checkout on each customer's
  // EARLIEST order: the scan is newest-first, so the last write wins. Only
  // read when a customer gets their Customer ID (see ./codes.ts).
  const checkoutByCustomer = new Map<string, CheckoutDetails>()
  // Each customer's orders, newest first: where a guest row's name and phone
  // come from when the customer record has none.
  const sourcesByCustomer = new Map<string, CheckoutSource[]>()
  for (const o of orders) {
    if (o.customer_id) {
      const details = checkoutDetailsOf(o.metadata)
      if (details.company || details.contact_person) {
        checkoutByCustomer.set(o.customer_id, details)
      }
      const list = sourcesByCustomer.get(o.customer_id) ?? []
      list.push(o as CheckoutSource)
      sourcesByCustomer.set(o.customer_id, list)
    }
    if (!o.customer_id || o.status === "canceled") continue
    orderCounts.set(o.customer_id, (orderCounts.get(o.customer_id) ?? 0) + 1)
  }

  const totalRecords = customerMeta?.count ?? customers.length
  const truncated = totalRecords > CUSTOMER_SCAN_CAP
  const ordersForPage = orderMeta?.count ?? orders.length

  // Guest placeholder + registered record for one email → one row (see the
  // file header and `fold.ts`).
  const folded = foldCustomersByEmail(customers, orderCounts)

  // Admin-only Customer IDs ("C-TLRA-1Y8H", 2026-10-06), assigned the first
  // time a customer appears here. A row without an email gets none.
  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
  const codes = await ensureCustomerCodes(
    orderOps,
    folded
      .filter((row) => row.email)
      .map((row) => {
        const named = row.name !== row.email && row.name !== "Unnamed customer"
        const checkout = row.customer_ids
          .map((id) => checkoutByCustomer.get(id))
          .find(Boolean)
        return codeInput(
          {
            email: row.email!,
            full_name: named ? row.name : null,
            company: row.company,
          },
          checkout
        )
      })
  )
  // A guest who never placed an order (abandoned checkout) still left a name
  // and phone on their CART. Read carts only for rows the orders didn't fill.
  const isUnnamed = (row: (typeof folded)[number]) =>
    row.name === row.email || row.name === "Unnamed customer"
  const contactOf = (row: (typeof folded)[number]) =>
    checkoutContactOf(row.customer_ids.flatMap((id) => sourcesByCustomer.get(id) ?? []))
  const cartIds = folded
    .filter((row) => {
      const c = contactOf(row)
      return (isUnnamed(row) && !c.name) || (!row.phone && !c.phone)
    })
    .flatMap((row) => row.customer_ids)
  if (cartIds.length) {
    const { data: carts } = await query.graph({
      entity: "cart",
      fields: ["id", "customer_id", ...CHECKOUT_CONTACT_FIELDS],
      filters: { customer_id: cartIds },
      pagination: { skip: 0, take: ORDER_SCAN_CAP, order: { updated_at: "DESC" } },
    })
    // Appended AFTER the orders: an order is what the customer finally
    // confirmed, a cart may be a half-filled draft.
    for (const cart of carts) {
      if (!cart.customer_id) continue
      const list = sourcesByCustomer.get(cart.customer_id) ?? []
      list.push(cart as CheckoutSource)
      sourcesByCustomer.set(cart.customer_id, list)
    }
  }

  const rows = folded.map((row) => {
    const contact = contactOf(row)
    return {
      ...row,
      name: isUnnamed(row) ? contact.name ?? row.name : row.name,
      phone: row.phone ?? contact.phone,
      customer_code: row.email ? codes.get(row.email.trim().toLowerCase()) ?? null : null,
    }
  })

  // `total_customers` counts PEOPLE. When the scan saw every record (the
  // common case — CUSTOMER_SCAN_CAP is 1000), the folded row count is exact.
  // Past the cap the scan can't tell which unseen records are duplicates, so
  // it falls back to the record count and `truncated` says the list is
  // incomplete anyway. A registered email is unique in Medusa, so the
  // whole-dataset registered count is already a count of people.
  const totalCustomers = truncated ? totalRecords : rows.length

  res.json({
    customers: rows,
    total_customers: totalCustomers,
    // Whole-dataset count, not a tally over `rows` — `rows` is capped at
    // CUSTOMER_SCAN_CAP, so counting it would understate the split on any
    // store past that cap.
    registered_customers: registeredMeta?.count ?? 0,
    // More customers exist than this page returned — the LIST is incomplete.
    truncated,
    // The order counts for the customers ABOVE may be undercounts — the
    // filtered order scan (customer_id IN this page's ids) itself hit its
    // cap. Distinct from `truncated`: the customer list can be complete
    // while still having unreliable counts, or vice versa.
    counts_sampled: ordersForPage > ORDER_SCAN_CAP,
  })
}

/** `YYYY-MM-DD` only — the exact shape concatenated into an ISO instant above.
 *  Deliberately not a full calendar check (so "2026-02-30" passes): the goal
 *  is to reject the URL-typo case ("lastweek", "07/30/2026") before it reaches
 *  the DB as a malformed ISO string. Identical to `../inventory/route.ts`'s;
 *  kept local rather than shared because the two routes are otherwise
 *  unrelated and a shared date-utils module would be a bigger commitment than
 *  one regex justifies. */
function isIsoDate(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(v)
}
