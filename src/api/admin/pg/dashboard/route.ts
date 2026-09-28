import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ORDER_OPS_MODULE } from "../../../../modules/order-ops"
import type { OrderStage } from "../../../../modules/order-ops/models/order-assignment"
import { ORDER_STAGES } from "../../../../modules/order-ops/models/order-assignment"
import type OrderOpsModuleService from "../../../../modules/order-ops/service"
import { formatOrderNumber } from "../../../../utils/order-number"
import {
  ORDER_ITEM_DETAIL_FIELDS,
  orderItemQuantity,
} from "../../../../utils/order-items"
import { createdAtPredicate, parseDateWindow } from "../orders-ops/date-window"

/** Orders scanned for the revenue sum. Fine at launch scale; the `sampled`
 *  flag in the response goes true when the store outgrows it, which is the
 *  cue to move this aggregation into SQL. */
const REVENUE_SCAN_CAP = 1000

/**
 * Aggregated stats for the custom admin Dashboard page (Figma Overview frame
 * 2246:1702): stat cards, stage chips, and the recent-orders list.
 *
 * `?start=YYYY-MM-DD&end=YYYY-MM-DD` (2026-09-28, the Overview's date bar)
 * scopes the ORDER figures to orders placed in that window: total_orders,
 * new_orders, total_revenue and recent_orders. In Progress, the stage chips
 * and the catalogue counts stay LIVE (user decision: "what's in progress
 * right now" doesn't depend on a date). Same UTC, end-day-inclusive window as
 * the Orders screen (`orders-ops/date-window.ts`). Both absent = all time.
 * `all_orders` is the unfiltered count, for the bar's "N of M orders".
 */
export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)

  const parsedWindow = parseDateWindow(
    typeof req.query.start === "string" ? req.query.start : "",
    typeof req.query.end === "string" ? req.query.end : ""
  )
  if (!parsedWindow.ok) {
    res.status(400).json({ message: parsedWindow.message })
    return
  }
  const window = parsedWindow.value
  const orderFilters = window ? createdAtPredicate(window) : {}

  // ── Orders: count + revenue ────────────────────────────────────────────
  // Explicit newest-first order: this is what makes the admin UI's "most
  // recent 1,000 orders" sampled-note copy true. Without it the scan has no
  // defined recency and the note would assert something this query never
  // established. Do not remove as "redundant" with the default sort.
  const { data: orders, metadata: orderMeta } = await query.graph({
    entity: "order",
    fields: ["id", "total", "currency_code", "status"],
    filters: orderFilters,
    pagination: {
      skip: 0,
      take: REVENUE_SCAN_CAP,
      order: { created_at: "DESC" },
    },
  })

  const totalOrders = orderMeta?.count ?? orders.length
  const nonCanceled = orders.filter((o) => o.status !== "canceled")
  const totalRevenue = nonCanceled.reduce(
    (sum, o) => sum + Number(o.total || 0),
    0
  )
  const currencyCode = orders[0]?.currency_code || "ghs"

  // ── Fulfilment stage chips (order-ops assignments) ─────────────────────
  const assignments = await orderOps.listOrderAssignments(
    {},
    { select: ["order_id", "stage"], take: REVENUE_SCAN_CAP * 5 }
  )
  const stages = Object.fromEntries(
    ORDER_STAGES.map((s) => [s, 0])
  ) as Record<OrderStage, number>
  for (const a of assignments) {
    stages[a.stage as OrderStage] += 1
  }
  // Orders that predate the order-ops module have no assignment row yet —
  // they have never been touched by staff, so they count as "new".
  // (All orders, not the window: the chips describe the live store.)
  const allOrders = window
    ? ((
        await query.graph({
          entity: "order",
          fields: ["id"],
          pagination: { skip: 0, take: 1 },
        })
      ).metadata?.count ?? 0)
    : totalOrders
  stages.new += Math.max(0, allOrders - assignments.length)

  // "N new" under Total Orders: in a window, the scanned orders still at the
  // new stage (no assignment row counts as new, same rule as above).
  let newOrders = stages.new
  if (window) {
    const ids = orders.map((o) => o.id)
    const scoped = ids.length
      ? await orderOps.listOrderAssignments(
          { order_id: ids },
          { select: ["order_id", "stage"], take: ids.length }
        )
      : []
    const stageOf = new Map(scoped.map((a) => [a.order_id, a.stage]))
    newOrders = ids.filter((id) => (stageOf.get(id) ?? "new") === "new").length
  }

  // ── Catalog counts ─────────────────────────────────────────────────────
  const { metadata: productMeta } = await query.graph({
    entity: "product",
    fields: ["id"],
    filters: { status: "published" },
    pagination: { skip: 0, take: 1 },
  })
  const { metadata: categoryMeta } = await query.graph({
    entity: "product_category",
    fields: ["id"],
    pagination: { skip: 0, take: 1 },
  })

  // ── Recent orders ──────────────────────────────────────────────────────
  const { data: recent } = await query.graph({
    entity: "order",
    fields: [
      "id",
      "display_id",
      "total",
      "currency_code",
      "status",
      "created_at",
      "email",
      "items.title",
      // ⚠ Requesting `items.*` at all makes Medusa recompute `total` from the
      // item relations it actually loaded — so asking for item fields WITHOUT
      // the prices collapses every line to zero and `total` becomes the
      // shipping fee alone. Live symptom: PG-2026-002 read GH₵36.57 here while
      // the Orders table showed its real GH₵237.71. The revenue scan above is
      // correct precisely BECAUSE it requests no item relations and keeps the
      // stored total. Do not prune these as unused.
      "items.unit_price",
      "items.tax_lines.rate",
      "items.adjustments.amount",
      "shipping_methods.amount",
      ...ORDER_ITEM_DETAIL_FIELDS,
    ],
    filters: orderFilters,
    pagination: {
      skip: 0,
      take: 5,
      order: { created_at: "DESC" },
    },
  })

  const recentAssignments = recent.length
    ? await orderOps.listOrderAssignments({
        order_id: recent.map((o) => o.id),
      })
    : []
  const stageByOrder = new Map(
    recentAssignments.map((a) => [a.order_id, a.stage])
  )

  const recentOrders = recent.map((o) => ({
    id: o.id,
    display_id: o.display_id,
    order_number: formatOrderNumber(o.display_id, o.created_at, o.id),
    created_at: o.created_at,
    total: Number(o.total || 0),
    currency_code: o.currency_code,
    status: o.status,
    stage: stageByOrder.get(o.id) ?? "new",
    first_item_title: o.items?.[0]?.title ?? null,
    total_quantity: (o.items || []).reduce(
      (sum, i) => sum + orderItemQuantity(i),
      0
    ),
  }))

  res.json({
    stats: {
      total_orders: totalOrders,
      all_orders: allOrders,
      new_orders: newOrders,
      in_progress: stages.in_progress,
      active_products: productMeta?.count ?? 0,
      product_categories: categoryMeta?.count ?? 0,
      total_revenue: totalRevenue,
      currency_code: currencyCode,
      sampled: totalOrders > REVENUE_SCAN_CAP,
    },
    stages,
    recent_orders: recentOrders,
  })
}
