import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  checkoutDetailsOf,
  codeInput,
  CHECKOUT_CONTACT_FIELDS,
  checkoutContactOf,
  ensureCustomerCodes,
  type CheckoutSource,
} from "../codes"
import { ORDER_OPS_MODULE } from "../../../../../modules/order-ops"
import type { OrderStage } from "../../../../../modules/order-ops/models/order-assignment"
import type OrderOpsModuleService from "../../../../../modules/order-ops/service"
import { formatOrderNumber } from "../../../../../utils/order-number"
import {
  ORDER_ITEM_DETAIL_FIELDS,
  orderItemQuantity,
} from "../../../../../utils/order-items"

/**
 * One customer, everything the admin Customer Detail dialog renders: the
 * customer record, their saved addresses, lifetime stats, and their order
 * history.
 *
 * Sibling of `../route.ts` (the list) and shaped like
 * `../../orders/[id]/route.ts` (the order detail): ONE call per opened row,
 * fetched on demand, so the list endpoint doesn't have to carry per-customer
 * order history for every row it returns.
 *
 * ⚠ The order query requests `items.unit_price`, `items.tax_lines.rate`,
 * `items.adjustments.amount` and `shipping_methods.amount` even though none of
 * them is rendered. Medusa computes an order's `total` from the relations
 * actually loaded — without these every line item contributes ZERO and `total`
 * collapses to the shipping fee alone (the GH₵36.57-for-every-order bug the
 * orders-ops route documents at length). Do not prune them as unused. Same for
 * `ORDER_ITEM_DETAIL_FIELDS`, which is what makes per-item quantity resolve at
 * all (see `utils/order-items.ts`).
 *
 * ⚠ Cancelled orders are EXCLUDED from `stats.orders` and
 * `stats.lifetime_spend`, matching the list route, `dashboard/route.ts` and
 * `inventory/aggregate.ts` — the client's 2026-07-25 decision that a cancelled
 * order doesn't count toward aggregates. They are still RETURNED in `orders`
 * (with their cancelled stage) because the history is a record of what
 * happened, not an aggregate; the dialog labels them.
 */
const ORDER_SCAN_CAP = 100

const num = (v: unknown): number => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? n : 0
}

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)

  const customerId = req.params.id

  const {
    data: [customer],
  } = await query.graph({
    entity: "customer",
    filters: { id: customerId },
    fields: [
      "id",
      "email",
      "first_name",
      "last_name",
      "phone",
      "company_name",
      "has_account",
      "created_at",
      "updated_at",
      "metadata",
      "addresses.*",
    ],
  })

  if (!customer) {
    res.status(404).json({ message: "Customer not found" })
    return
  }

  // The same person's OTHER customer records — Medusa keeps a guest-checkout
  // placeholder (`has_account: false`) beside the registered record for one
  // email and never merges them (see `../fold.ts`). Orders placed signed-out
  // land on the placeholder, so the history and stats read across every
  // record that shares this email, or the dialog undercounts what this
  // person has bought. Both spellings are tried because guest emails are
  // stored as typed.
  const customerIds = await sameEmailCustomerIds(query, customer)

  const { data: orders, metadata: orderMeta } = await query.graph({
    entity: "order",
    filters: { customer_id: customerIds },
    fields: [
      "id",
      "display_id",
      "custom_display_id",
      "created_at",
      "status",
      "email",
      "currency_code",
      "total",
      // Checkout company / contact person (the Customer ID's letters), and
      // the name / phone fallback when the record has none (../codes.ts).
      ...CHECKOUT_CONTACT_FIELDS,
      "items.title",
      "items.product_title",
      "items.variant_title",
      // ⚠ Load-bearing for `total` — see the file header.
      "items.unit_price",
      "items.tax_lines.rate",
      "items.adjustments.amount",
      "shipping_methods.amount",
      ...ORDER_ITEM_DETAIL_FIELDS,
    ],
    pagination: {
      skip: 0,
      take: ORDER_SCAN_CAP,
      // `id` is a tiebreaker, not decoration: `created_at` defaults to
      // transaction start time, so bulk-imported orders tie exactly and
      // Postgres gives no stable order among ties. Same reasoning as
      // `orders-ops/route.ts`.
      order: { created_at: "DESC", id: "DESC" },
    },
  })

  // Stage lives on `order_assignment` in a different module, so it can't be
  // joined into the query above — one narrow follow-up read, keyed by the
  // order ids actually returned. An order with no assignment row is
  // implicitly stage "new" (see `orders-ops/route.ts`).
  const assignments = orders.length
    ? await orderOps.listOrderAssignments(
        { order_id: orders.map((o) => o.id) },
        { take: null }
      )
    : []
  const stageByOrder = new Map(
    assignments.map((a) => [a.order_id as string, a.stage as OrderStage])
  )

  const orderRows = orders.map((o) => {
    const items = o.items ?? []
    return {
      id: o.id,
      display_id: o.display_id,
      order_number: formatOrderNumber(o),
      created_at: o.created_at,
      total: num(o.total),
      currency_code: o.currency_code,
      native_status: o.status,
      email: o.email ?? null,
      stage: (stageByOrder.get(o.id) ?? "new") as OrderStage,
      first_item_title: items[0]?.product_title || items[0]?.title || null,
      first_item_variant: items[0]?.variant_title || null,
      items_count: items.length,
      total_quantity: items.reduce(
        (sum, i) => sum + orderItemQuantity(i),
        0
      ),
    }
  })

  // Stats over the SCANNED orders only. `orders_truncated` (below) says so
  // when the scan hit its cap, so the dialog can mark the figures as a floor
  // rather than presenting an undercount as a lifetime total — same
  // convention as the list route's `counts_sampled`.
  const scannedTotal = orderMeta?.count ?? orderRows.length
  const counted = orderRows.filter((o) => o.native_status !== "canceled")

  // First/last are read off the ORDER of the array, not a `.sort()` of the
  // timestamps: `query.graph` hands back `created_at` as a Date, and Array
  // .sort()'s default comparator stringifies — "Sun Aug 02 2026…" sorts by
  // weekday name, silently reporting the wrong dates. The query already
  // ordered by created_at DESC, so index 0 is the newest.
  //
  // ⚠ When `orders_truncated` is true, `first_order_at` is the oldest order
  // SCANNED, not the customer's genuine first — same floor caveat as the
  // counts beside it, and why the dialog marks the whole block.
  const lastOrderAt = counted[0]?.created_at ?? null
  const firstOrderAt = counted[counted.length - 1]?.created_at ?? null

  // Same fallback as the list: a guest record has no name / phone of its own,
  // so use what they typed at checkout, orders first, then carts (a guest who
  // never completed an order).
  const recordName = [customer.first_name, customer.last_name]
    .filter(Boolean)
    .join(" ")
  let contact = checkoutContactOf(orders as CheckoutSource[])
  if ((!recordName && !contact.name) || (!customer.phone && !contact.phone)) {
    const { data: carts } = await query.graph({
      entity: "cart",
      fields: ["id", ...CHECKOUT_CONTACT_FIELDS],
      filters: { customer_id: customerIds },
      pagination: { skip: 0, take: 50, order: { updated_at: "DESC" } },
    })
    contact = checkoutContactOf([...(orders as CheckoutSource[]), ...(carts as CheckoutSource[])])
  }
  const name = recordName || contact.name || customer.email || "Unnamed customer"

  // Admin-only Customer ID (2026-10-06): the one the list already assigned,
  // or a new one from this record + the earliest order's checkout details.
  let customerCode: string | null = null
  if (customer.email) {
    const checkout = [...orders]
      .reverse()
      .map((o) => checkoutDetailsOf(o.metadata))
      .find((d) => d.company || d.contact_person)
    const codes = await ensureCustomerCodes(orderOps, [
      codeInput(
        {
          email: customer.email,
          first_name: customer.first_name,
          last_name: customer.last_name,
          company: customer.company_name,
        },
        checkout
      ),
    ])
    customerCode = codes.get(customer.email.trim().toLowerCase()) ?? null
  }

  res.json({
    customer: {
      id: customer.id,
      customer_code: customerCode,
      name,
      first_name: customer.first_name ?? null,
      last_name: customer.last_name ?? null,
      email: customer.email ?? null,
      // Same rule as the list: the record's phone, else the newest order's.
      phone: customer.phone || contact.phone,
      company: customer.company_name ?? null,
      // The Account column's source of truth: Medusa sets this false for a
      // customer record created by a guest checkout, true once they register.
      has_account: Boolean(customer.has_account),
      created_at: customer.created_at,
      updated_at: customer.updated_at,
      metadata: (customer.metadata as Record<string, unknown> | null) ?? null,
      addresses: (customer.addresses ?? []).map((a: any) => ({
        id: a.id,
        address_name: a.address_name ?? null,
        first_name: a.first_name ?? null,
        last_name: a.last_name ?? null,
        company: a.company ?? null,
        address_1: a.address_1 ?? null,
        address_2: a.address_2 ?? null,
        city: a.city ?? null,
        province: a.province ?? null,
        postal_code: a.postal_code ?? null,
        country_code: a.country_code ?? null,
        phone: a.phone ?? null,
        is_default_shipping: Boolean(a.is_default_shipping),
        is_default_billing: Boolean(a.is_default_billing),
      })),
    },
    stats: {
      orders: counted.length,
      cancelled_orders: orderRows.length - counted.length,
      lifetime_spend: counted.reduce((sum, o) => sum + o.total, 0),
      first_order_at: firstOrderAt,
      last_order_at: lastOrderAt,
      // The currency of the orders actually scanned. Null when there are none
      // — never defaulted to GHS, which would be an invented fact about a
      // customer who has never ordered.
      currency_code: counted[0]?.currency_code ?? null,
    },
    orders: orderRows,
    // More orders exist than were scanned: the HISTORY below is one page and
    // the stats above are a floor, not a lifetime total.
    orders_truncated: scannedTotal > ORDER_SCAN_CAP,
  })
}

/** This customer's id plus every other customer record with the same email
 *  (case-insensitive), the opened record first. Just `[id]` when the record
 *  has no email — nothing to match on. */
async function sameEmailCustomerIds(
  query: { graph: (cfg: Record<string, unknown>) => Promise<{ data: any[] }> },
  customer: { id: string; email?: string | null }
): Promise<string[]> {
  const email = (customer.email ?? "").trim()
  if (!email) return [customer.id]

  const spellings = Array.from(new Set([email, email.toLowerCase()]))
  const { data: siblings } = await query.graph({
    entity: "customer",
    filters: { email: spellings },
    fields: ["id", "email"],
  })

  const ids = [customer.id]
  for (const s of siblings ?? []) {
    if (
      s?.id &&
      s.id !== customer.id &&
      typeof s.email === "string" &&
      s.email.trim().toLowerCase() === email.toLowerCase()
    ) {
      ids.push(s.id)
    }
  }
  return ids
}
