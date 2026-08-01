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
import {
  assembleStageCounts,
  assignmentMatchWhere,
  assignmentMissWhere,
  hasAssignmentFilter,
  hasMore,
  likePattern,
  looksLikeOrderNumber,
  orphanMatchesFilters,
  parsePageParams,
  parseWorkerFilter,
  type WorkerFilter,
} from "./query-plan"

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
 * ⚠ Scaling ceiling, stated honestly: resolving a stage/worker filter
 * materialises the ids of every order in that stage, not just the page's. At
 * this store's scale that is a few thousand short strings at worst. If the
 * order table ever reaches the point where that IN list is the bottleneck, the
 * fix is to denormalise the order's placement timestamp onto
 * `order_assignment` and paginate THAT table instead — which needs a migration
 * and so was deliberately not done here.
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

  const stageParam = req.query.stage as string | undefined
  const q = ((req.query.q as string) || "").trim()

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

  const page = parsePageParams(req.query.limit, req.query.offset)
  if (!page.ok) {
    res.status(400).json({ message: page.message })
    return
  }
  const { limit, offset } = page.value

  const filters: OrdersOpsFilters = {
    stage: (stageParam as OrderStage) || "",
    worker: parseWorkerFilter(req.query.worker as string | undefined),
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

  // ── 2. stage/worker → an id whitelist or blacklist for the order query ──
  const orderIdFilter = await resolveAssignmentIdFilter(
    orderOps,
    filters,
    searchIds
  )
  if (orderIdFilter.kind === "none") {
    // The filters can't match anything (e.g. a worker with no orders). Counts
    // still describe the q+worker scope, so they are computed as usual.
    res.json({
      orders: [],
      count: 0,
      limit,
      offset,
      has_more: false,
      stage_counts: await computeStageCounts(
        orderOps,
        orderModule,
        filters,
        searchIds
      ),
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
      "shipping_methods.amount",
      ...ORDER_ITEM_DETAIL_FIELDS,
    ],
    ...(orderFilters ? { filters: orderFilters } : {}),
    pagination: { skip: offset, take: limit, order: { created_at: "DESC" } },
  })

  const count = metadata?.count ?? orders.length

  const assignments = orders.length
    ? await orderOps.listOrderAssignments(
        { order_id: orders.map((o) => o.id) },
        { take: NO_LIMIT }
      )
    : []
  const byOrder = new Map(assignments.map((a) => [a.order_id, a]))

  const rows = orders.map((o) => {
    const a = byOrder.get(o.id)
    const items = o.items || []
    return {
      id: o.id,
      display_id: o.display_id,
      order_number: formatOrderNumber(o.display_id, o.created_at, o.id),
      created_at: o.created_at,
      total: Number(o.total || 0),
      currency_code: o.currency_code,
      native_status: o.status,
      email: o.email,
      stage: (a?.stage ?? "new") as OrderStage,
      assigned_to_id: a?.assigned_to_id ?? null,
      assigned_to_name: a?.assigned_to_name ?? null,
      first_item_title: items[0]?.product_title || items[0]?.title || null,
      first_item_variant: items[0]?.variant_title || null,
      items_count: items.length,
      total_quantity: items.reduce((sum, i) => sum + orderItemQuantity(i), 0),
    }
  })

  res.json({
    orders: rows,
    count,
    limit,
    offset,
    has_more: hasMore(count, offset, rows.length),
    stage_counts: await computeStageCounts(
      orderOps,
      orderModule,
      filters,
      searchIds
    ),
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

type IdFilter =
  /** No constraint — every order qualifies. */
  | { kind: "all" }
  /** Nothing can match; skip the order query entirely. */
  | { kind: "none" }
  /** Pass straight to `filters.id` — either an $in list or an $nin operator. */
  | { kind: "constrained"; value: string[] | { $nin: string[] } }

/**
 * Turn the stage/worker filters (plus any `q` id set) into a filter for the
 * paginated order query.
 *
 * The blacklist branch is what keeps orders with NO assignment row in the
 * `new`/`unassigned` results: they aren't in any assignment table row, so
 * "every order EXCEPT the assignment rows that miss" includes them.
 */
async function resolveAssignmentIdFilter(
  orderOps: OrderOpsModuleService,
  filters: OrdersOpsFilters,
  searchIds: string[] | null
): Promise<IdFilter> {
  const scope = searchIds ? { order_id: searchIds } : {}

  if (!hasAssignmentFilter(filters.stage, filters.worker)) {
    return searchIds ? { kind: "constrained", value: searchIds } : { kind: "all" }
  }

  if (orphanMatchesFilters(filters.stage, filters.worker)) {
    const miss = assignmentMissWhere(filters.stage, filters.worker)
    // hasAssignmentFilter && orphanMatchesFilters guarantees a predicate.
    const misses = miss
      ? await orderOps.listOrderAssignments(
          { ...scope, ...miss },
          { select: ["order_id"], take: NO_LIMIT }
        )
      : []
    const excluded = new Set(misses.map((m) => m.order_id))

    if (searchIds) {
      // Subtract in JS so the order query only ever needs a plain $in list.
      const kept = searchIds.filter((id) => !excluded.has(id))
      return kept.length
        ? { kind: "constrained", value: kept }
        : { kind: "none" }
    }
    return excluded.size
      ? { kind: "constrained", value: { $nin: Array.from(excluded) } }
      : { kind: "all" }
  }

  const matches = await orderOps.listOrderAssignments(
    { ...scope, ...assignmentMatchWhere(filters.stage, filters.worker) },
    { select: ["order_id"], take: NO_LIMIT }
  )
  const ids = Array.from(new Set(matches.map((m) => m.order_id)))
  return ids.length ? { kind: "constrained", value: ids } : { kind: "none" }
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
 */
async function computeStageCounts(
  orderOps: OrderOpsModuleService,
  orderModule: IOrderModuleService,
  filters: OrdersOpsFilters,
  searchIds: string[] | null
): Promise<Record<OrderStage, number>> {
  const scope = searchIds ? { order_id: searchIds } : {}
  const workerWhere = assignmentMatchWhere("", filters.worker)

  const perStage = zeroStageCounts()
  for (const stage of ORDER_STAGES) {
    const [, n] = await orderOps.listAndCountOrderAssignments(
      { ...scope, ...workerWhere, stage },
      { select: ["id"], take: 1 }
    )
    perStage[stage] = n
  }

  const orphansInScope = orphanMatchesFilters("", filters.worker)
  let orphans = 0
  if (orphansInScope) {
    const [, assignedInScope] = await orderOps.listAndCountOrderAssignments(
      scope,
      { select: ["id"], take: 1 }
    )
    const [, ordersInScope] = await orderModule.listAndCountOrders(
      (searchIds ? { id: searchIds } : {}) as unknown as Parameters<
        IOrderModuleService["listAndCountOrders"]
      >[0],
      { select: ["id"], take: 1 }
    )
    orphans = ordersInScope - assignedInScope
  }

  return assembleStageCounts(perStage, orphans, orphansInScope)
}
