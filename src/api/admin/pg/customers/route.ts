import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

/**
 * Customers, with a real per-customer order count, for the admin Customers
 * screen (Figma 3847:20531).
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
 */
const CUSTOMER_SCAN_CAP = 1000
const ORDER_SCAN_CAP = 5000

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data: customers, metadata: customerMeta } = await query.graph({
    entity: "customer",
    fields: ["id", "email", "first_name", "last_name", "phone", "company_name"],
    pagination: {
      skip: 0,
      take: CUSTOMER_SCAN_CAP,
      order: { created_at: "DESC" },
    },
  })

  const { data: orders, metadata: orderMeta } = customers.length
    ? await query.graph({
        entity: "order",
        fields: ["id", "customer_id", "status"],
        filters: { customer_id: customers.map((c) => c.id) },
        pagination: {
          skip: 0,
          take: ORDER_SCAN_CAP,
          order: { created_at: "DESC" },
        },
      })
    : {
        data: [] as { id: string; customer_id: string | null; status: string }[],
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
  for (const o of orders) {
    if (!o.customer_id || o.status === "canceled") continue
    orderCounts.set(o.customer_id, (orderCounts.get(o.customer_id) ?? 0) + 1)
  }

  const totalCustomers = customerMeta?.count ?? customers.length
  const ordersForPage = orderMeta?.count ?? orders.length

  const rows = customers.map((c) => {
    const name =
      [c.first_name, c.last_name].filter(Boolean).join(" ") ||
      c.email ||
      "Unnamed customer"
    return {
      id: c.id,
      name,
      email: c.email ?? null,
      phone: c.phone ?? null,
      company: c.company_name ?? null,
      orders: orderCounts.get(c.id) ?? 0,
    }
  })

  res.json({
    customers: rows,
    total_customers: totalCustomers,
    // More customers exist than this page returned — the LIST is incomplete.
    truncated: totalCustomers > CUSTOMER_SCAN_CAP,
    // The order counts for the customers ABOVE may be undercounts — the
    // filtered order scan (customer_id IN this page's ids) itself hit its
    // cap. Distinct from `truncated`: the customer list can be complete
    // while still having unreliable counts, or vice versa.
    counts_sampled: ordersForPage > ORDER_SCAN_CAP,
  })
}
