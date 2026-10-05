import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  ORDER_ITEM_DETAIL_FIELDS,
  orderItemQuantity,
} from "../../../../utils/order-items"
import { buildInventoryPayload, type RawProduct } from "./aggregate"
import { withoutArchivedVariants } from "../../../../utils/archive"

/** Orders scanned for the date-scoped "Ordered in range" column. Same posture
 *  as the dashboard route's REVENUE_SCAN_CAP — fine at launch scale. */
const ORDER_SCAN_CAP = 1000

/**
 * Everything the admin Inventory screen needs, in one request.
 *
 * Medusa has no endpoint returning product → variant → inventory level →
 * reservations together, and the order-vs-staff reservation split is our
 * semantics rather than Medusa's, so the join and the arithmetic happen here.
 * The arithmetic itself lives in ./aggregate.ts and is unit-tested.
 */
export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  // ── Stock location. The seed creates exactly one; multi-location is out of
  //    scope, so we anchor everything to the first.
  const { data: locations } = await query.graph({
    entity: "stock_location",
    fields: ["id"],
    pagination: { skip: 0, take: 1 },
  })
  const locationId = locations?.[0]?.id
  if (!locationId) {
    res.json({
      location_id: "",
      products: [],
      stats: {
        products_tracked: 0,
        total_stock: 0,
        units_reserved: 0,
        stock_alerts: 0,
        sampled: false,
      },
    })
    return
  }

  // ── Catalog + inventory + reservations in one graph walk.
  //    `variants.inventory` is the link fieldAlias for the InventoryItem and
  //    resolves to a LIST even though a variant has one item.
  const { data: allProducts } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "title",
      "categories.name",
      "variants.id",
      "variants.title",
      "variants.sku",
      "variants.metadata",
      "variants.inventory.id",
      "variants.inventory.metadata",
      "variants.inventory.location_levels.location_id",
      "variants.inventory.location_levels.stocked_quantity",
      "variants.inventory.reservation_items.id",
      "variants.inventory.reservation_items.quantity",
      "variants.inventory.reservation_items.line_item_id",
      "variants.inventory.reservation_items.description",
      "variants.inventory.reservation_items.created_at",
    ],
    filters: { status: "published" },
  })
  // Archived variants (2026-10-05) are retired: no stock to manage, no alerts.
  const products = withoutArchivedVariants(allProducts)

  // ── Date-scoped ordered units. The ONLY figure the range affects.
  //    start/end now live in the URL (the admin screen moved the range to
  //    search params), which means an operator can hand-edit them — validate
  //    before they reach the DB layer, or a typo surfaces as "Could not
  //    reach the commerce backend", wrongly blaming the backend for a bad URL.
  const rawStart = typeof req.query.start === "string" ? req.query.start : undefined
  const rawEnd = typeof req.query.end === "string" ? req.query.end : undefined
  if (rawStart !== undefined && !isIsoDate(rawStart)) {
    res.status(400).json({ message: `"start" must be a date in YYYY-MM-DD format, got "${rawStart}".` })
    return
  }
  if (rawEnd !== undefined && !isIsoDate(rawEnd)) {
    res.status(400).json({ message: `"end" must be a date in YYYY-MM-DD format, got "${rawEnd}".` })
    return
  }

  // ⚠ `?ordered=none` SKIPS the scan above entirely. The admin portal removed
  // the "Ordered in range" column (2026-08-02) and now always sends it.
  //
  // This is not a micro-optimisation. `sumOrderedUnits` reads up to
  // ORDER_SCAN_CAP orders WITH their line items on every request, and the
  // caller dropping start/end would have made that scan UNBOUNDED by date
  // rather than free — the most expensive query on the screen, for a figure
  // nothing renders. Opt-out rather than opt-in so no other caller silently
  // loses the figure.
  //
  // Every variant then reports `ordered_in_range: 0` and `stats.sampled:
  // false`, which is why the portal's read seam documents the field as
  // meaningless under this param — a real zero and "not computed" look
  // identical, so a UI must not show one believing it is the other.
  const skipOrdered = req.query.ordered === "none"
  const { totals: orderedInRange, sampled } = skipOrdered
    ? { totals: new Map<string, number>(), sampled: false }
    : await sumOrderedUnits(query, rawStart, rawEnd)

  res.json(
    buildInventoryPayload({
      locationId,
      products: products as RawProduct[],
      orderedInRange,
      sampled,
    })
  )
}

/** `YYYY-MM-DD` only — the exact shape `sumOrderedUnits` concatenates into an
 *  ISO instant below. Deliberately not a full date-validity check (e.g.
 *  "2026-02-30" passes): the goal is to reject the URL-typo case ("lastweek",
 *  "07/30/2026") before it reaches the DB as a malformed ISO string, not to
 *  validate calendars. `new Date(...)` downstream still catches truly
 *  impossible dates by producing an Invalid Date that the query simply
 *  matches nothing against. */
function isIsoDate(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(v)
}

type GraphQuery = {
  graph: (
    cfg: Record<string, unknown>
  ) => Promise<{ data: unknown[]; metadata?: { count?: number } }>
}

/**
 * variantId → units ordered, over the requested window — plus whether the
 * scan behind it was truncated.
 *
 * ⚠ Quantity MUST come through orderItemQuantity(): a raw query.graph on
 * `order` returns `items.quantity` as undefined — it lives on `items.detail`.
 * Reading it directly is the documented cause of a past "Qty undefined" bug.
 */
async function sumOrderedUnits(
  query: GraphQuery,
  start?: string,
  end?: string
): Promise<{ totals: Map<string, number>; sampled: boolean }> {
  const filters: Record<string, unknown> = {}
  if (start || end) {
    const createdAt: Record<string, string> = {}
    if (start) createdAt.$gte = `${start}T00:00:00.000Z`
    if (end) createdAt.$lte = `${end}T23:59:59.999Z`
    filters.created_at = createdAt
  }

  const { data: orders, metadata } = await query.graph({
    entity: "order",
    fields: ["id", "status", "items.variant_id", ...ORDER_ITEM_DETAIL_FIELDS],
    filters,
    // Deterministic truncation past the cap, biased toward recent orders —
    // without an `order`, a scan beyond ORDER_SCAN_CAP is an arbitrary
    // DB-ordered slice, not "the most recent 1,000" (hits `?range=all` first).
    pagination: { skip: 0, take: ORDER_SCAN_CAP, order: { created_at: "DESC" } },
  })

  const totals = new Map<string, number>()
  type RawOrder = {
    status?: string | null
    items?: ({ variant_id?: string | null } & Parameters<typeof orderItemQuantity>[0])[] | null
  }
  for (const order of orders as RawOrder[]) {
    // A cancelled order didn't consume anything.
    if (order.status === "canceled") continue
    for (const item of order.items ?? []) {
      const variantId = item?.variant_id
      if (!variantId) continue
      totals.set(variantId, (totals.get(variantId) ?? 0) + orderItemQuantity(item))
    }
  }

  // `metadata.count` is the TOTAL matching the filter, independent of
  // `pagination.take` — the same shape the dashboard route (`stats.sampled`)
  // uses to detect this, and the same one orders-ops now uses for its `count`
  // (it no longer has a scan cap, so its old `truncated` flag is gone).
  // Falls back to the scanned length so a query.graph shape
  // without metadata still degrades to "not sampled" rather than throwing.
  const totalMatching = metadata?.count ?? orders.length
  return { totals, sampled: totalMatching > ORDER_SCAN_CAP }
}
