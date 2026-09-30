import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import type { IOrderModuleService } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { ORDER_OPS_MODULE } from "../../../../modules/order-ops"
import type { OrderStage } from "../../../../modules/order-ops/models/order-assignment"
import { ORDER_STAGES } from "../../../../modules/order-ops/models/order-assignment"
import type OrderOpsModuleService from "../../../../modules/order-ops/service"
import {
  formatOrderNumber,
  parseOrderNumberToDisplayId,
} from "../../../../utils/order-number"
import {
  ORDER_ITEM_DETAIL_FIELDS,
  orderItemQuantity,
} from "../../../../utils/order-items"
import { isPlatformFeeLine, orderPlatformFeeTotal } from "../../../../utils/platform-fee-config"
import { fulfillmentMethodOf } from "../../../../utils/pickup"
import { listPickupOptionIds } from "../../../../utils/pickup-options"
import {
  assembleStageCounts,
  assignmentMatchWhere,
  hasMore,
  likePattern,
  looksLikeOrderNumber,
  orphanMatchesFilters,
  parsePageParams,
  parseSingleParam,
  parseWorkerFilter,
  resolveAssignmentIdFilter,
  type WorkerFilter,
} from "./query-plan"
import {
  createdAtPredicate,
  intersectIds,
  parseDateWindow,
} from "./date-window"
import { describeProgress } from "../../../../modules/yango-delivery/claim-progress"
import { chargeBreakdownFromTotals } from "../../../../utils/charge-breakdown"
import { getConfiguredLevies } from "../../../../utils/levy-config"

/**
 * Orders joined with their ops assignment for the Team Orders admin page
 * (Figma Orders frame 2246:1910).
 *
 * Query params: stage, worker ("unassigned" | user id), q (order number, email
 * or product text), limit (default 20, max 100), offset (default 0).
 *
 * ── How this paginates ────────────────────────────────────────────────────
 * The expensive query — orders WITH their line items, tax lines, adjustments
 * and shipping methods, which is what makes `total` correct — fetches exactly
 * one page from the database. It used to scan the newest 500 orders and filter
 * in JS, reporting a `truncated` flag once the store outgrew that; both the cap
 * and the flag are gone.
 *
 * `stage`/`worker` live on `order_assignment` in a different module, so they
 * cannot be joined into that query. They are resolved first into an order-id
 * whitelist (or, see below, a blacklist) read from the narrow assignment
 * table, and that id set is handed to the paginated order query. `q` is
 * resolved the same way, out of a handful of indexed sub-searches.
 *
 * ⚠ Scaling ceiling, stated honestly. Resolving a stage/worker filter
 * materialises order ids — but WHICH ids depends on the branch, and the two
 * scale in opposite directions:
 *
 *   • Whitelist (`?stage=delivered`, `?worker=usr_1`, and any pair that a
 *     row-less order can't satisfy): the ids of every order that MATCHES.
 *     Grows with the size of the thing you asked for, which is the intuitive
 *     behaviour.
 *
 *   • Blacklist (`?stage=new`, `?worker=unassigned` — the two most-clicked
 *     filters, and the only ones that must also return orders with no
 *     assignment row): the ids of every order that does NOT match, sent as a
 *     `NOT IN`. That grows as the COMPLEMENT grows: a store with 200 new and
 *     50,000 delivered orders sends a 50,000-id `NOT IN` to fetch 20 rows.
 *     Selecting the busiest filter is therefore the most expensive query here,
 *     and it gets worse every time an order is delivered.
 *
 * The tempting shortcut — "once every order has an assignment row, the cheaper
 * whitelist returns the same set" — is NOT deployed, because this route cannot
 * prove that precondition. The only orphan signal available is
 * `computeStageCounts`' `orders_in_scope − assignment_rows_in_scope`, and a
 * STALE assignment row (one outliving its order, e.g. after a soft delete)
 * inflates the subtrahend: 100 orders, 100 rows of which one is stale, reads
 * as 0 orphans while one row-less order really exists. Switching branches on
 * that number would silently drop that order from the default operations view
 * — precisely the failure this whole change removed. Proving it properly needs
 * a cross-module anti-join the query graph does not expose.
 *
 * So the real fix, when the `NOT IN` becomes the bottleneck, stays what it was:
 * denormalise the order's placement timestamp onto `order_assignment` and
 * paginate THAT table, which needs a migration and was deliberately not done
 * here. At this store's scale the id list is a few thousand short strings.
 *
 * ── Orders with no assignment row ─────────────────────────────────────────
 * An order with no `order_assignment` row is implicitly stage "new" and
 * unassigned. `subscribers/order-ops-init.ts` creates the row on `order.placed`
 * and `scripts/backfill-order-assignments.ts` closes the gap for older orders,
 * but this route never assumes either has run: when the filters admit such
 * orders it excludes the assignment rows that MISS instead of including the
 * ones that match, so a row-less order is returned by virtue of not being
 * excluded. See `query-plan.ts`.
 */

/** Two-column reads off `order_assignment` and the search sub-queries are
 *  deliberately unlimited — `take: null` means "no LIMIT" in Medusa's
 *  `buildQuery`. A cap here would silently drop matching orders, which is the
 *  exact failure this change exists to remove. */
const NO_LIMIT = null

type OrdersOpsFilters = {
  stage: OrderStage | ""
  worker: WorkerFilter
  q: string
}

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
  const orderModule = req.scope.resolve<IOrderModuleService>(Modules.ORDER)

  // Repeated params are rejected, not resolved: `?q=a&q=b` used to reach
  // `.trim()` on an array and 500, and `?worker=a&worker=b` used to become an
  // `$in` over both — a result matching neither of the two filters the URL
  // claims. Same rule `limit`/`offset` already follow.
  const single = [
    ["stage", req.query.stage],
    ["worker", req.query.worker],
    ["q", req.query.q],
    ["start", req.query.start],
    ["end", req.query.end],
  ] as const
  const text: Record<string, string> = {}
  for (const [name, raw] of single) {
    const parsed = parseSingleParam(name, raw)
    if (!parsed.ok) {
      res.status(400).json({ message: parsed.message })
      return
    }
    text[name] = parsed.value
  }
  const stageParam = text.stage
  const q = text.q

  // An unrecognised `?stage=` used to be silently ignored, which returned the
  // FULL order list under a UI that said it was filtered — a hand-edited URL
  // quietly showing unfiltered data. Reject it instead, so the portal's
  // "Invalid filter" panel is reachable and truthful.
  //
  // `worker` deliberately isn't validated the same way: an unknown worker id
  // filters down to zero rows rather than widening the result, so it can't
  // misrepresent scope, and validating it would need a user lookup per request
  // that would 400 on a real, orderless colleague.
  if (stageParam && !ORDER_STAGES.includes(stageParam as OrderStage)) {
    res.status(400).json({
      message: `stage must be one of: ${ORDER_STAGES.join(", ")}`,
    })
    return
  }

  // A malformed date is the operator's own hand-edited URL, not an outage —
  // 400 so the portal's "Invalid filter" panel is reachable and truthful, the
  // same rule `stage` already follows.
  const parsedWindow = parseDateWindow(text.start, text.end)
  if (!parsedWindow.ok) {
    res.status(400).json({ message: parsedWindow.message })
    return
  }
  const dateWindow = parsedWindow.value

  const page = parsePageParams(req.query.limit, req.query.offset)
  if (!page.ok) {
    res.status(400).json({ message: page.message })
    return
  }
  const { limit, offset } = page.value

  const filters: OrdersOpsFilters = {
    stage: (stageParam as OrderStage) || "",
    worker: parseWorkerFilter(text.worker || undefined),
    q,
  }

  // ── 1. `q` → the set of order ids it matches, across the WHOLE dataset ──
  let searchIds: string[] | null = null
  if (q) {
    searchIds = await resolveSearchIds(orderModule, q)
    if (searchIds.length === 0) {
      res.json({
        orders: [],
        count: 0,
        limit,
        offset,
        has_more: false,
        stage_counts: zeroStageCounts(),
      })
      return
    }
  }

  // ── 1b. A date window scopes the SAME way `q` does — as an id set ────────
  //
  // ⚠ NOT as a `created_at` filter on the order query alone. The stage chip
  // counts are counted off `order_assignment`, which carries no order date, so
  // a filter applied only to the page would leave the chips reporting ALL-TIME
  // numbers above a windowed table — a filtered-looking UI over unfiltered
  // figures, exactly the defect the `stage` validation above exists to stop.
  //
  // Folding the window into `searchIds` makes the page, `count`,
  // `computeStageCounts` and the orphan subtraction all date-correct at once,
  // because every one of them already scopes off `searchIds`.
  if (dateWindow) {
    const inWindow = await orderModule.listOrders(
      createdAtPredicate(dateWindow) as unknown as Parameters<
        IOrderModuleService["listOrders"]
      >[0],
      { select: ["id"], take: NO_LIMIT }
    )
    searchIds = intersectIds(
      searchIds,
      inWindow.map((o) => o.id)
    )
    if (searchIds.length === 0) {
      res.json({
        orders: [],
        count: 0,
        limit,
        offset,
        has_more: false,
        stage_counts: zeroStageCounts(),
      })
      return
    }
  }

  // ── 2. stage/worker → an id whitelist or blacklist for the order query ──
  //
  // The chip counts depend on `filters` + `searchIds` ONLY — never on which
  // orders this page happens to contain — so they are fired alongside the id
  // resolution rather than after the page comes back. Both are awaited by the
  // same `Promise.all`, so neither can be left floating if the other rejects.
  const [orderIdFilter, stageCounts] = await Promise.all([
    resolveAssignmentIdFilter(
      (where) =>
        orderOps.listOrderAssignments(where, {
          select: ["order_id"],
          take: NO_LIMIT,
        }) as Promise<{ order_id: string }[]>,
      filters,
      searchIds
    ),
    computeStageCounts(orderOps, orderModule, filters, searchIds),
  ])

  if (orderIdFilter.kind === "none") {
    // The filters can't match anything (e.g. a worker with no orders). Counts
    // still describe the q+worker scope, so they are reported as usual.
    res.json({
      orders: [],
      count: 0,
      limit,
      offset,
      has_more: false,
      stage_counts: stageCounts,
    })
    return
  }

  const orderFilters =
    orderIdFilter.kind === "all" ? undefined : { id: orderIdFilter.value }

  // ── 3. One page of orders, straight from the database ──────────────────
  const { data: orders, metadata } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "display_id",
      "created_at",
      "total",
      // Before-tax figures for the CSV's charge columns (charge-breakdown.ts).
      "item_subtotal",
      "shipping_subtotal",
      "discount_subtotal",
      "currency_code",
      "status",
      "email",
      "items.title",
      "items.product_title",
      "items.variant_title",
      // ⚠ These four are what make `total` above CORRECT — they are not
      // rendered by the list. Medusa computes an order's total from the
      // relations actually loaded, so without the item prices, tax lines,
      // adjustments and shipping amount every line item contributes ZERO and
      // `total` collapses to the shipping fee alone. Live symptom before this
      // was every order in the table reading GH₵36.57 (a GH₵30 delivery fee
      // plus 21.9% tax) while the detail dialog — which does request these —
      // showed the real GH₵563.79. Do not prune them as unused.
      "items.unit_price",
      "items.tax_lines.rate",
      "items.adjustments.amount",
      // Where the platform-fee flag lives — without it the fee line is
      // indistinguishable from a product and lands in the item list below.
      "items.metadata",
      "shipping_methods.amount",
      // Same rule as the four above, for delivery: without its tax lines and
      // the tax-inclusive flags, delivery is priced untaxed and `total` falls
      // short by the delivery's VAT once tax is charged.
      "shipping_methods.tax_lines.rate",
      "shipping_methods.adjustments.amount",
      "shipping_methods.is_tax_inclusive",
      "shipping_methods.name",
      "items.is_tax_inclusive",
      // Delivery vs pickup (self-pickup, 2026-09-22): the charged option, with
      // the cart's recorded choice as a fallback hint (see utils/pickup.ts).
      "shipping_methods.shipping_option_id",
      "metadata",
      ...ORDER_ITEM_DETAIL_FIELDS,
    ],
    ...(orderFilters ? { filters: orderFilters } : {}),
    // ⚠ `id` is a TIEBREAKER, not decoration. `created_at` alone is not a
    // unique sort key, and Postgres gives no stable order among ties — so two
    // orders sharing a timestamp could appear on BOTH page 1 and page 2, one
    // row shown twice and another never seen. Not hypothetical: Medusa's
    // `created_at` defaults to `now()`, which is TRANSACTION start time, so
    // every order written in one transaction (seeds, catalog re-imports, bulk
    // historical imports) ties exactly. MikroORM passes a multi-key `order`
    // object through as `orderBy` verbatim (buildQuery → findOptions.orderBy),
    // emitting `ORDER BY created_at DESC, id DESC` in key order.
    pagination: {
      skip: offset,
      take: limit,
      order: { created_at: "DESC", id: "DESC" },
    },
  })

  const count = metadata?.count ?? orders.length

  const [assignments, pickupIds] = await Promise.all([
    orders.length
      ? orderOps.listOrderAssignments(
          { order_id: orders.map((o) => o.id) },
          { take: NO_LIMIT }
        )
      : Promise.resolve([]),
    listPickupOptionIds(query),
  ])
  const levies = await getConfiguredLevies(query as any)
  const byOrder = new Map(assignments.map((a) => [a.order_id, a]))

  // "Updated by" (2026-08-18) — the LATEST activity per order, because many
  // users can work one order: the column shows who touched it last, and the
  // full per-person history lives in the dialog's Activity History tab.
  // One query for the page, newest-first, then first-seen-wins per order.
  // take: 20 × page size bounds it; an order with more than ~everyone's
  // activity above it in the window falls back to "—", which the operator
  // resolves by opening the timeline.
  const recentActivities = orders.length
    ? await orderOps.listOrderActivities(
        { order_id: orders.map((o) => o.id) },
        { order: { created_at: "DESC" }, take: orders.length * 20 }
      )
    : []
  const latestByOrder = new Map<
    string,
    { actor_name: string | null; created_at: Date | string }
  >()
  for (const act of recentActivities) {
    if (!latestByOrder.has(act.order_id)) {
      latestByOrder.set(act.order_id, {
        actor_name: act.actor_name,
        created_at: act.created_at,
      })
    }
  }

  const rows = orders.map((o) => {
    const a = byOrder.get(o.id)
    // The platform fee is a CHARGE riding the cart as a line item — client
    // rule 2026-08-11: never in any item list or item count. It stays inside
    // `o.total` (that is what the customer paid); it just isn't a product.
    const items = (o.items || []).filter(
      (i): i is NonNullable<typeof i> => i != null && !isPlatformFeeLine(i)
    )
    const fulfillmentMethod = fulfillmentMethodOf(
      o.shipping_methods as { shipping_option_id?: string | null }[] | null,
      pickupIds,
      (o.metadata as Record<string, unknown> | null)?.fulfillment_method
    )
    const b = chargeBreakdownFromTotals(
      o as any,
      {
        platformFee: orderPlatformFeeTotal(o.items as any),
        method: fulfillmentMethod,
      },
      levies
    )
    return {
      id: o.id,
      display_id: o.display_id,
      order_number: formatOrderNumber(o.display_id, o.created_at, o.id),
      created_at: o.created_at,
      total: Number(o.total || 0),
      // The charge ladder as plain numbers — the CSV export's columns
      // (Subtotal, Discount, Delivery, Platform Fee, VAT, NHIL, GETFund).
      charges: {
        subtotal: b.subtotal,
        discount: b.discount,
        delivery: b.deliveryFee,
        platform_fee: b.platformFee,
        vat: b.vat,
        nhil: b.nhil,
        getfund: b.getfund,
        total: b.total,
      },
      currency_code: o.currency_code,
      native_status: o.status,
      email: o.email,
      stage: (a?.stage ?? "new") as OrderStage,
      fulfillment_method: fulfillmentMethod,
      assigned_to_id: a?.assigned_to_id ?? null,
      assigned_to_name: a?.assigned_to_name ?? null,
      updated_by_name: latestByOrder.get(o.id)?.actor_name ?? null,
      updated_by_at: latestByOrder.get(o.id)?.created_at ?? null,
      delivery: {
        delivery_class: a?.delivery_class ?? null,
        vehicle_type: a?.vehicle_type ?? null,
        loaders: a?.loaders ?? null,
        pickup_date: a?.pickup_date ?? null,
        pickup_time: a?.pickup_time ?? null,
        delivery_time: a?.delivery_time ?? null,
        driver_note: a?.driver_note ?? null,
        confirmation_codes: a?.confirmation_codes ?? false,
        scheduled_at: a?.scheduled_at ?? null,
        yango_claim_id: a?.yango_claim_id ?? null,
        yango_status: a?.yango_status ?? null,
        yango_price: a?.yango_price ?? null,
        yango_currency: a?.yango_currency ?? null,
        yango_tracking_url: a?.yango_tracking_url ?? null,
        yango_progress: a?.yango_progress ?? null,
        yango_progress_text: a?.yango_claim_id
          ? describeProgress(String(a.yango_status ?? "accepted"), (a.yango_progress as never) ?? null)
          : null,
        booked_at: a?.booked_at ?? null,
      },
      first_item_title: items[0]?.product_title || items[0]?.title || null,
      first_item_variant: items[0]?.variant_title || null,
      items_count: items.length,
      total_quantity: items.reduce((sum, i) => sum + orderItemQuantity(i), 0),
      // The FULL item list, for the CSV export — the table renders only the
      // first item, but an export showing one line of a three-line order is
      // data loss to whoever sums it. Titles fall back the same way as
      // `first_item_title`; quantities come from `items.detail` via
      // `orderItemQuantity` (⚠ `i.quantity` itself is undefined on this
      // query.graph read — see the medusa-order-item-quantity-gotcha memory).
      items: items.map((i) => ({
        title: i.product_title || i.title || null,
        variant: i.variant_title || null,
        quantity: orderItemQuantity(i),
      })),
    }
  })

  res.json({
    orders: rows,
    count,
    limit,
    offset,
    has_more: hasMore(count, offset, rows.length),
    stage_counts: stageCounts,
  })
}

function zeroStageCounts(): Record<OrderStage, number> {
  return Object.fromEntries(ORDER_STAGES.map((s) => [s, 0])) as Record<
    OrderStage,
    number
  >
}

/**
 * `q` → order ids, searched across the whole dataset rather than a window.
 *
 * Four sub-searches, unioned:
 *   1. `custom_display_id` ILIKE — the stored "PG-2026-002" string, so partial
 *      numbers ("PG-2026") work.
 *   2. `display_id` exact — the order number is COMPUTED for orders placed
 *      before `custom_display_id` was stamped, so those can only be found by
 *      parsing the typed number back to a display_id. Guarded by
 *      `looksLikeOrderNumber` so a product search doesn't pull in a
 *      coincidentally-numbered order.
 *   3. `email` ILIKE.
 *   4. line-item title / product title / variant title ILIKE, mapped back to
 *      orders through the `order_item` join.
 *
 * ⚠ KNOWN GAP — a PARTIAL order number only finds orders that carry a stored
 * `custom_display_id`. Sub-search 2 can't help: `parseOrderNumberToDisplayId`
 * takes the LAST run of digits, so "PG-2026" parses to display_id 2026 — the
 * year, not an order — and matches nothing (or, on a store with 2026+ orders,
 * the wrong one). Full numbers ("PG-2026-002") work everywhere because the
 * last digit run really is the display_id. The fix is not more parsing — the
 * year/id ambiguity is genuine — it is to close the gap at the source by
 * running `scripts/backfill-custom-display-id.ts`, after which sub-search 1
 * covers every order and this caveat disappears.
 */
async function resolveSearchIds(
  orderModule: IOrderModuleService,
  q: string
): Promise<string[]> {
  const pattern = likePattern(q)

  const orderPredicates: Record<string, unknown>[] = [
    { custom_display_id: { $ilike: pattern } },
    { email: { $ilike: pattern } },
  ]
  if (looksLikeOrderNumber(q)) {
    const displayId = parseOrderNumberToDisplayId(q)
    if (displayId != null) {
      orderPredicates.push({ display_id: displayId })
    }
  }

  const direct = await orderModule.listOrders(
    { $or: orderPredicates } as unknown as Parameters<
      IOrderModuleService["listOrders"]
    >[0],
    { select: ["id"], take: NO_LIMIT }
  )

  // Line items carry the product text but no order_id — in Medusa v2 the link
  // lives on the `order_item` join table (OrderLineItem ⇄ Order). Two narrow
  // hops rather than a nested relation filter, which the query graph does not
  // expose for this pair.
  const lineItems = await orderModule.listOrderLineItems(
    {
      $or: [
        { title: { $ilike: pattern } },
        { product_title: { $ilike: pattern } },
        { variant_title: { $ilike: pattern } },
      ],
    } as unknown as Parameters<IOrderModuleService["listOrderLineItems"]>[0],
    { select: ["id"], take: NO_LIMIT }
  )

  let viaItems: { order_id: string }[] = []
  if (lineItems.length) {
    // `listOrderItems` is generated by MedusaService for every model the order
    // module registers (OrderItem is one of them) but isn't declared on
    // IOrderModuleService, hence the cast.
    viaItems = (await (
      orderModule as unknown as {
        listOrderItems: (
          filters: Record<string, unknown>,
          config: Record<string, unknown>
        ) => Promise<{ order_id: string }[]>
      }
    ).listOrderItems(
      { item_id: lineItems.map((l) => l.id) },
      { select: ["order_id"], take: NO_LIMIT }
    )) as { order_id: string }[]
  }

  const ids = new Set<string>()
  for (const o of direct) {
    ids.add(o.id)
  }
  for (const oi of viaItems) {
    if (oi?.order_id) {
      ids.add(oi.order_id)
    }
  }
  return Array.from(ids)
}

/**
 * Per-stage totals over the WHOLE dataset the operator is currently looking
 * at, minus the stage filter itself.
 *
 * The chips ARE the stage selector, so they describe "what you would get if
 * you clicked this chip, keeping your other filters" — the `q` and `worker`
 * filters are applied, `stage` is not. Applying `stage` too would zero out
 * every chip except the selected one, which tells the operator nothing and
 * makes the other chips unusable as navigation.
 *
 * Cost: five COUNT queries against the narrow `order_assignment` table, plus
 * two more to work out how many orders in scope have no row at all. All are
 * counts — none of them loads rows — so this is O(1) memory regardless of how
 * large the store gets. It is NOT computed over the returned page: "New (12)"
 * above a 20-row page showing 3 would be a number describing nothing.
 *
 * ⚠ All seven run CONCURRENTLY. They were sequential `await`s in a loop, which
 * on the busiest admin screen meant seven serial round-trips stacked on top of
 * the order page and the assignment fetch — nine, over a Render↔Neon hop,
 * where the route this replaced did two. Nothing here depends on anything else
 * here, so the only thing the sequencing bought was latency.
 *
 * ⚠ Known imprecision, bounded and reported rather than papered over: a STALE
 * assignment row (one outliving its order, e.g. after a soft delete) is still
 * counted by its stage, so that chip can read one higher than the number of
 * orders the same filter actually returns. It also hides a real orphan from
 * the subtraction below. Detecting stale rows needs a cross-module anti-join
 * the query graph doesn't expose; the clamp in `assembleStageCounts` only
 * covers the case where the subtraction goes outright negative.
 */
async function computeStageCounts(
  orderOps: OrderOpsModuleService,
  orderModule: IOrderModuleService,
  filters: OrdersOpsFilters,
  searchIds: string[] | null
): Promise<Record<OrderStage, number>> {
  const scope = searchIds ? { order_id: searchIds } : {}
  const workerWhere = assignmentMatchWhere("", filters.worker)
  const orphansInScope = orphanMatchesFilters("", filters.worker)

  const countAssignments = async (where: Record<string, unknown>) => {
    const [, n] = await orderOps.listAndCountOrderAssignments(where, {
      select: ["id"],
      take: 1,
    })
    return n
  }

  const [stageCounts, assignedInScope, ordersInScope] = await Promise.all([
    Promise.all(
      ORDER_STAGES.map((stage) =>
        countAssignments({ ...scope, ...workerWhere, stage })
      )
    ),
    orphansInScope ? countAssignments(scope) : Promise.resolve(0),
    orphansInScope
      ? orderModule
          .listAndCountOrders(
            (searchIds ? { id: searchIds } : {}) as unknown as Parameters<
              IOrderModuleService["listAndCountOrders"]
            >[0],
            { select: ["id"], take: 1 }
          )
          .then(([, n]) => n)
      : Promise.resolve(0),
  ])

  const perStage = zeroStageCounts()
  ORDER_STAGES.forEach((stage, i) => {
    perStage[stage] = stageCounts[i]
  })

  return assembleStageCounts(
    perStage,
    ordersInScope - assignedInScope,
    orphansInScope
  )
}
