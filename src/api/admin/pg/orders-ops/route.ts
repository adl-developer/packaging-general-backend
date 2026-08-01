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

/**
 * Orders joined with their ops assignment for the Team Orders admin page
 * (Figma Orders frame 2246:1910).
 *
 * Query params: stage, worker ("unassigned" | user id), q (order number or
 * product text). Filtering happens in JS over the newest SCAN_CAP orders —
 * plenty at launch scale; the `truncated` flag flips when the store outgrows
 * it, which is the cue to push filters into SQL.
 */
const SCAN_CAP = 500

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)

  const stageFilter = req.query.stage as string | undefined
  const workerFilter = req.query.worker as string | undefined
  const q = ((req.query.q as string) || "").trim().toLowerCase()

  // An unrecognised `?stage=` used to be silently ignored, which returned the
  // FULL order list under a UI that said it was filtered — a hand-edited URL
  // quietly showing unfiltered data. Reject it instead, so the portal's
  // "Invalid filter" panel is reachable and truthful.
  //
  // `worker` deliberately isn't validated the same way: an unknown worker id
  // filters down to zero rows rather than widening the result, so it can't
  // misrepresent scope, and validating it would need a user lookup per request
  // that would 400 on a real, orderless colleague.
  if (stageFilter && !ORDER_STAGES.includes(stageFilter as OrderStage)) {
    res.status(400).json({
      message: `stage must be one of: ${ORDER_STAGES.join(", ")}`,
    })
    return
  }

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
    pagination: { skip: 0, take: SCAN_CAP, order: { created_at: "DESC" } },
  })

  const assignments = orders.length
    ? await orderOps.listOrderAssignments(
        { order_id: orders.map((o) => o.id) },
        { take: SCAN_CAP }
      )
    : []
  const byOrder = new Map(assignments.map((a) => [a.order_id, a]))

  const stageCounts = Object.fromEntries(
    ORDER_STAGES.map((s) => [s, 0])
  ) as Record<OrderStage, number>

  const rows = orders.map((o) => {
    const a = byOrder.get(o.id)
    const stage = (a?.stage ?? "new") as OrderStage
    stageCounts[stage] += 1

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
      stage,
      assigned_to_id: a?.assigned_to_id ?? null,
      assigned_to_name: a?.assigned_to_name ?? null,
      first_item_title: items[0]?.product_title || items[0]?.title || null,
      first_item_variant: items[0]?.variant_title || null,
      items_count: items.length,
      total_quantity: items.reduce(
        (sum, i) => sum + orderItemQuantity(i),
        0
      ),
      // Searchable haystack assembled server-side so q matching sees the
      // same strings the UI renders.
      _search: [
        formatOrderNumber(o.display_id, o.created_at, o.id),
        String(o.display_id ?? ""),
        o.email ?? "",
        ...items.flatMap((i) => [
          i?.product_title ?? "",
          i?.title ?? "",
          i?.variant_title ?? "",
        ]),
      ]
        .join(" ")
        .toLowerCase(),
    }
  })

  let filtered = rows
  // Already validated above — anything unrecognised returned 400.
  if (stageFilter) {
    filtered = filtered.filter((r) => r.stage === stageFilter)
  }
  if (workerFilter === "unassigned") {
    filtered = filtered.filter((r) => !r.assigned_to_id)
  } else if (workerFilter) {
    filtered = filtered.filter((r) => r.assigned_to_id === workerFilter)
  }
  if (q) {
    filtered = filtered.filter((r) => r._search.includes(q))
  }

  res.json({
    orders: filtered.map(({ _search, ...row }) => row),
    count: filtered.length,
    total_orders: metadata?.count ?? rows.length,
    stage_counts: stageCounts,
    truncated: (metadata?.count ?? 0) > SCAN_CAP,
  })
}
