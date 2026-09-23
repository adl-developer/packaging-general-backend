/**
 * Pure aggregation for the admin Inventory screen.
 *
 * Kept free of the container and of query.graph so every rule here is
 * unit-testable. The route (./route.ts) does the I/O and hands raw rows in.
 *
 * Reservation partition is the crux: Medusa creates a ReservationItem per order
 * line at placement (line_item_id SET). A staff hold is the same entity with
 * line_item_id NULL — natively supported by POST /admin/reservations. So:
 *   orders_used = Σ reservations WITH a line_item_id
 *   reserved    = Σ reservations WITHOUT one
 *   available   = stocked − orders_used − reserved
 */

export type RawReservation = {
  id: string
  quantity?: number | null
  line_item_id?: string | null
  description?: string | null
  created_at?: string | null
}

export type RawLevel = {
  location_id?: string | null
  stocked_quantity?: number | null
}

export type RawInventoryItem = {
  id: string
  metadata?: Record<string, unknown> | null
  location_levels?: RawLevel[] | null
  reservation_items?: RawReservation[] | null
}

export type RawVariant = {
  id: string
  title?: string | null
  sku?: string | null
  /** Medusa link fieldAlias `variants.inventory` — a LIST, even for one item. */
  inventory?: RawInventoryItem[] | null
}

export type RawProduct = {
  id: string
  title?: string | null
  categories?: { name?: string | null }[] | null
  variants?: RawVariant[] | null
}

export type AggregateInput = {
  locationId: string
  products: RawProduct[]
  /** variantId → units ordered inside the selected window. */
  orderedInRange: Map<string, number>
  /** Set by route.ts when its order scan hit ORDER_SCAN_CAP for the
   *  requested date range — the "Ordered in range"/"Ordered (all time)"
   *  figures above may be an undercount, not a wrong-but-complete total.
   *  Optional so an older caller can omit it and this reads as "not
   *  sampled", same as today. */
  sampled?: boolean
}

export type StaffReservation = {
  id: string
  quantity: number
  reason: string | null
  created_at: string | null
}

export type VariantRow = {
  id: string
  inventory_item_id: string
  title: string
  sku: string | null
  total_stock: number
  orders_used: number
  reserved: number
  available: number
  ordered_in_range: number
  threshold: number | null
  in_alert: boolean
  staff_reservations: StaffReservation[]
}

export type ProductRow = {
  id: string
  title: string
  category: string | null
  total_stock: number
  orders_used: number
  reserved: number
  available: number
  ordered_in_range: number
  threshold: number | null
  threshold_mixed: boolean
  in_alert: boolean
  variants: VariantRow[]
}

export type InventoryPayload = {
  location_id: string
  products: ProductRow[]
  stats: {
    products_tracked: number
    total_stock: number
    units_reserved: number
    stock_alerts: number
    /** True when the order scan behind "Ordered in range" hit
     *  ORDER_SCAN_CAP — the figure is a floor, not a complete total.
     *  Optional so an older backend response still typechecks and simply
     *  renders as today (never sampled). */
    sampled?: boolean
  }
}

/** Threshold off an inventory item's metadata. Anything non-numeric is "unset". */
export function readThreshold(
  metadata: Record<string, unknown> | null | undefined
): number | null {
  const raw = metadata?.low_stock_threshold
  // A blank/whitespace string is Medusa's own "this key was cleared" residue
  // (see setThreshold in ./resolve.ts, which writes "" so Medusa's metadata
  // merge removes the key) — it must never reach Number(), where
  // Number("") === 0 would misread a cleared threshold as "alert at 0".
  if (typeof raw === "string" && raw.trim() === "") return null
  const n = typeof raw === "string" ? Number(raw) : raw
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? n : 0
}

function buildVariant(
  variant: RawVariant,
  locationId: string,
  orderedInRange: Map<string, number>
): VariantRow | null {
  const item = variant.inventory?.[0]
  // No inventory item = not stock-managed (e.g. the print-setup service
  // product). It has no stock to report, so it is not a row.
  if (!item) return null

  const totalStock = (item.location_levels ?? [])
    .filter((l) => l.location_id === locationId)
    .reduce((sum, l) => sum + num(l.stocked_quantity), 0)

  const reservations = item.reservation_items ?? []
  let ordersUsed = 0
  let reserved = 0
  const staffReservations: StaffReservation[] = []

  for (const r of reservations) {
    const qty = num(r.quantity)
    if (r.line_item_id) {
      ordersUsed += qty
    } else {
      reserved += qty
      staffReservations.push({
        id: r.id,
        quantity: qty,
        reason: r.description ?? null,
        created_at: r.created_at ?? null,
      })
    }
  }

  const threshold = readThreshold(item.metadata)
  // Clamped: a negative "available" is never useful to a human, and with
  // placeholder stock it would only ever be a data artefact.
  const available = Math.max(0, totalStock - ordersUsed - reserved)

  return {
    id: variant.id,
    inventory_item_id: item.id,
    title: variant.title ?? "-",
    sku: variant.sku ?? null,
    total_stock: totalStock,
    orders_used: ordersUsed,
    reserved,
    available,
    ordered_in_range: orderedInRange.get(variant.id) ?? 0,
    threshold,
    in_alert: threshold !== null && available <= threshold,
    staff_reservations: staffReservations,
  }
}

export function buildInventoryPayload(input: AggregateInput): InventoryPayload {
  const products: ProductRow[] = []

  for (const p of input.products) {
    const variants = (p.variants ?? [])
      .map((v) => buildVariant(v, input.locationId, input.orderedInRange))
      .filter((v): v is VariantRow => v !== null)

    if (!variants.length) continue

    const sum = (pick: (v: VariantRow) => number) =>
      variants.reduce((acc, v) => acc + pick(v), 0)

    // One threshold for the row only when every variant agrees (including all
    // being unset). Any disagreement reads as "Mixed" rather than picking one.
    const distinct = new Set(variants.map((v) => v.threshold))
    const mixed = distinct.size > 1

    products.push({
      id: p.id,
      title: p.title ?? "-",
      category: p.categories?.[0]?.name ?? null,
      total_stock: sum((v) => v.total_stock),
      orders_used: sum((v) => v.orders_used),
      reserved: sum((v) => v.reserved),
      available: sum((v) => v.available),
      ordered_in_range: sum((v) => v.ordered_in_range),
      threshold: mixed ? null : (variants[0].threshold ?? null),
      threshold_mixed: mixed,
      in_alert: variants.some((v) => v.in_alert),
      variants,
    })
  }

  return {
    location_id: input.locationId,
    products,
    stats: {
      products_tracked: products.length,
      total_stock: products.reduce((a, p) => a + p.total_stock, 0),
      // Staff holds ONLY — deliberately excludes order commitments, matching
      // the Reserved column.
      units_reserved: products.reduce((a, p) => a + p.reserved, 0),
      stock_alerts: products.filter((p) => p.in_alert).length,
      sampled: input.sampled ?? false,
    },
  }
}
