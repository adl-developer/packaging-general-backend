import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { formatOrderNumber, type OrderNumberSource } from "../../../../utils/order-number"
import {
  buildItemIndex,
  buildReservationsPayload,
  type RawProduct,
  type RawReservation,
} from "./aggregate"

/**
 * Everything the admin Reservations screen needs, in one request.
 *
 * Medusa's `GET /admin/reservations` returns bare ReservationItems: an
 * inventory item id, a quantity and nothing an operator can read. This route
 * joins them to the catalog, resolves order numbers for the order-linked ones,
 * and returns the history rows too (see ./aggregate.ts on why closing
 * soft-deletes). The arithmetic lives in that pure module and is unit-tested.
 */

/** Reservations scanned per request. Same posture as the Inventory route's
 *  ORDER_SCAN_CAP — fine at launch scale, and `sampled` says so out loud when
 *  it is not. Soft-deleted history accumulates here, so this cap is what stops
 *  the screen degrading as the store ages. */
const RESERVATION_SCAN_CAP = 500

/** Orders scanned to turn line item ids into human order numbers. Only paid
 *  when the page actually contains order-linked reservations. */
const ORDER_SCAN_CAP = 1000

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  // ── Date window. Hand-editable in the URL, so validate before it reaches
  //    the aggregation — a typo must read as a bad request, not as an empty
  //    list that looks like "no reservations".
  const rawStart = typeof req.query.start === "string" ? req.query.start : undefined
  const rawEnd = typeof req.query.end === "string" ? req.query.end : undefined
  for (const [name, value] of [
    ["start", rawStart],
    ["end", rawEnd],
  ] as const) {
    if (value !== undefined && !isIsoDate(value)) {
      res.status(400).json({
        message: `"${name}" must be a date in YYYY-MM-DD format, got "${value}".`,
      })
      return
    }
  }

  const inventory = req.scope.resolve(Modules.INVENTORY)
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  // ── Reservations, INCLUDING the soft-deleted history.
  //    `withDeleted` is the whole reason this screen can show an outcome:
  //    Medusa's soft-delete ORM filter is `default: true`, so without it the
  //    closed rows are invisible.
  const reservations = (await inventory.listReservationItems(
    {},
    {
      withDeleted: true,
      take: RESERVATION_SCAN_CAP + 1,
      order: { created_at: "DESC" },
    }
  )) as unknown as RawReservation[]

  // Over-fetching by one is how "was this truncated?" is answered without a
  // second count query — the extra row is dropped, never rendered.
  const sampled = reservations.length > RESERVATION_SCAN_CAP
  const scanned = sampled
    ? reservations.slice(0, RESERVATION_SCAN_CAP)
    : reservations

  // ── inventory_item_id → catalog identity.
  //    Deliberately NOT filtered to `status: "published"` (unlike the
  //    Inventory route): a draft or unpublished product can still be holding
  //    real stock, and a reservation whose product silently vanished from
  //    this index renders as "Unknown product".
  const { data: products } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "title",
      "categories.name",
      "variants.id",
      "variants.title",
      "variants.sku",
      "variants.inventory.id",
    ],
  })

  const itemIndex = buildItemIndex(products as RawProduct[])

  // ── Order numbers, only if there is an order-linked reservation to label.
  const lineItemIds = new Set(
    scanned.map((r) => r.line_item_id).filter((id): id is string => Boolean(id))
  )
  const { numbers: orderNumbers, codes: orderCodes } = lineItemIds.size
    ? await resolveOrderNumbers(query, lineItemIds)
    : { numbers: new Map<string, number>(), codes: new Map<string, string>() }

  res.json(
    buildReservationsPayload({
      reservations: scanned,
      itemIndex,
      orderNumbers,
      orderCodes,
      start: rawStart,
      end: rawEnd,
      sampled,
    })
  )
}

/** `YYYY-MM-DD` only — the exact shape ./aggregate.ts concatenates into an ISO
 *  instant. Same rule, and same deliberate non-strictness about impossible
 *  calendar dates, as the Inventory route's copy. */
function isIsoDate(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(v)
}

type GraphQuery = {
  graph: (
    cfg: Record<string, unknown>
  ) => Promise<{ data: unknown[]; metadata?: { count?: number } }>
}

/**
 * line_item_id → human order number.
 *
 * ⚠ Resolved by scanning recent ORDERS, not by looking the line items up
 * directly. Medusa's joiner schema gives OrderLineItem no back-reference to
 * its order (it exposes `detail: OrderItem`, and OrderItem exposes only
 * `item: OrderLineItem`), so there is no `order_line_item → order` path
 * through query.graph. Walking orders downward is the shape the Inventory
 * route already uses successfully.
 *
 * An unresolved line item simply yields no number and the row still renders as
 * an order reservation — the badge never depends on this lookup succeeding.
 */
async function resolveOrderNumbers(
  query: GraphQuery,
  lineItemIds: Set<string>
): Promise<{ numbers: Map<string, number>; codes: Map<string, string> }> {
  const { data: orders } = await query.graph({
    entity: "order",
    fields: ["id", "display_id", "custom_display_id", "created_at", "items.id"],
    pagination: { skip: 0, take: ORDER_SCAN_CAP, order: { created_at: "DESC" } },
  })

  const numbers = new Map<string, number>()
  const codes = new Map<string, string>()
  type RawOrder = OrderNumberSource & { items?: { id?: string }[] | null }
  for (const order of orders as RawOrder[]) {
    if (typeof order.display_id !== "number") continue
    for (const item of order.items ?? []) {
      if (item?.id && lineItemIds.has(item.id)) {
        numbers.set(item.id, order.display_id)
        codes.set(item.id, formatOrderNumber(order))
      }
    }
  }
  return { numbers, codes }
}
