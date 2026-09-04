import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import { randomUUID } from "node:crypto"
import { ORDER_OPS_MODULE } from "../../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../../modules/order-ops/service"
import { YangoApiError } from "../../../../../../modules/yango-delivery/client"
import { quoteCurrency } from "../../../../../../modules/yango-delivery/types"
import { ORDER_ITEM_DETAIL_FIELDS } from "../../../../../../utils/order-items"
import { formatOrderNumber } from "../../../../../../utils/order-number"
import { resolveActor } from "../../../helpers"
import { syncMedusaToStage } from "../stage/medusa-sync"
import {
  deliveryBodySchema,
  describeDelivery,
  missingForSchedule,
} from "./delivery-details"
import {
  bookingBlocker,
  bookingDestination,
  bookingItems,
  buildClaimPayload,
  buildQuotePayload,
  claimPrice,
  decideBookingStart,
  manifestLines,
  pollUntilOffer,
  resolveWarehouse,
  resolveYangoClient,
  withBookingLock,
} from "./yango-booking"

/**
 * Delivery Setup persistence + Yango booking (Figma 4242:7174; quickstart
 * flow per delivery.yango.com/docs/en/api/express/quickstart).
 *
 * POST body: { action, delivery?, acknowledged_fee? }
 *   save           → store fields as a draft; stage untouched.
 *   schedule       → require the starred fields (merged state), sync Medusa,
 *                    stage=scheduled. No Yango call — scheduling is OUR
 *                    intent; booking is Yango's commitment.
 *   quote          → read-only check-price with the merged details. Returns
 *                    { enabled, price, currency } — enabled:false means Yango
 *                    is not configured (no token) or no coords/warehouse, and
 *                    the dialog falls back to plain scheduling.
 *   book           → the money step, quickstart order: claims/create
 *                    (?request_id= idempotency, persisted BEFORE the call so
 *                    a retry can't dispatch two couriers) → poll claims/info
 *                    for the offer → claims/accept starts the courier search.
 *                    Persists claim id/status/price/tracking on the
 *                    assignment and writes a delivery_booked activity.
 *   cancel_booking → quickstart cancel: cancel-info first; free cancels run;
 *                    paid ones 409 with the fee until the operator resends
 *                    with acknowledged_fee:true; couriers already carrying
 *                    items are support-only ("unavailable").
 *
 * Open to every authenticated portal user like the stage route — booking
 * spends the CLIENT's Yango balance, which every operator is trusted with;
 * only order-money (refunds) stays role-gated.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const parsed = deliveryBodySchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({
      message:
        parsed.error.issues[0]?.message ?? "Invalid delivery details payload.",
    })
    return
  }
  const { action, delivery, acknowledged_fee, pin } = parsed.data

  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
  const actor = await resolveActor(req)

  const assignment = await orderOps.ensureAssignment(req.params.id)
  if (assignment.stage === "cancelled") {
    res.status(400).json({
      message: "This order is cancelled — delivery cannot be set up.",
    })
    return
  }

  // Merge request over stored state so partial saves accumulate and the
  // stricter actions see the union. Deliberately NOT `??`: an explicit null
  // means "clear this field", an absent key means "leave it alone".
  const pick = <K extends keyof NonNullable<typeof delivery>>(key: K) =>
    delivery && delivery[key] !== undefined
      ? delivery[key]
      : (assignment[key as keyof typeof assignment] as NonNullable<
          typeof delivery
        >[K])
  const merged = {
    delivery_class: pick("delivery_class") ?? null,
    vehicle_type: pick("vehicle_type") ?? null,
    loaders: pick("loaders") ?? null,
    pickup_date: pick("pickup_date") ?? null,
    pickup_time: pick("pickup_time") ?? null,
    delivery_time: pick("delivery_time") ?? null,
    driver_note: pick("driver_note") ?? null,
  }

  // ── coordinate repair (step-3 rail) ───────────────────────────────────
  // Checkout lets a customer finish without a map pin, and Yango cannot
  // geocode — those orders are unbookable until someone drops the pin. This
  // writes it onto the order's shipping address metadata, the same place the
  // storefront stores it, so every reader (incl. the storefront's own order
  // views) sees one value.
  if (action === "set_pin") {
    if (!pin) {
      res.status(400).json({ message: "Missing pin coordinates." })
      return
    }
    const order = await loadOrder(req)
    const addressId = (order as { shipping_address?: { id?: string } } | null)
      ?.shipping_address?.id
    if (!addressId) {
      res.status(400).json({
        message: "This order has no shipping address to attach a pin to.",
      })
      return
    }
    const orderModule = req.scope.resolve(Modules.ORDER)
    const existingMeta =
      (order!.shipping_address?.metadata as Record<string, unknown> | null) ??
      {}
    await orderModule.updateOrderAddresses([
      {
        id: addressId,
        metadata: { ...existingMeta, lat: pin.lat, lng: pin.lng },
      },
    ])
    await orderOps.createOrderActivities({
      order_id: req.params.id,
      type: "delivery_updated",
      actor_id: actor.id,
      actor_name: actor.name,
      detail: `set the delivery map pin (${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)})`,
    })
    res.json({ ok: true, pin })
    return
  }

  // ── read-only quote ───────────────────────────────────────────────────
  if (action === "quote") {
    const client = resolveYangoClient(req.scope)
    const warehouse = await resolveWarehouse(req.scope)
    const order = await loadOrder(req)
    const dest = order ? bookingDestination(order) : null
    if (!client || !warehouse || !dest || !merged.delivery_class) {
      res.json({
        enabled: false,
        reason: !client
          ? "Yango is not configured on this environment."
          : !warehouse
            ? "Set the Business Location in Settings first."
            : !dest
              ? "This order has no delivery map pin."
              : "Choose a delivery class first.",
      })
      return
    }
    try {
      const quote = await client.checkPrice(
        buildQuotePayload(
          warehouse,
          dest,
          { ...merged, delivery_class: merged.delivery_class } as Parameters<
            typeof buildQuotePayload
          >[2],
          order!.items?.length ?? 1
        )
      )
      res.json({
        enabled: true,
        price: quote.price,
        currency: quoteCurrency(quote),
        // Extras the live API sends (validated 2026-09-03) — the dialog shows
        // "~46 min · 18.4 km" beside the price so the operator can sanity-
        // check the route the quote is for.
        eta_minutes: quote.eta != null ? Math.round(quote.eta) : null,
        distance_km:
          quote.distance_meters != null
            ? Math.round(quote.distance_meters / 100) / 10
            : null,
      })
    } catch (e) {
      res.json({ enabled: true, price: null, currency: null, error: yangoMessage(e) })
    }
    return
  }

  // ── booking (the money step) ──────────────────────────────────────────
  if (action === "book") {
    const missing = missingForSchedule(merged)
    if (missing) {
      res.status(400).json({ message: missing })
      return
    }
    const client = resolveYangoClient(req.scope)
    if (!client) {
      res.status(400).json({
        message: "Yango is not configured on this environment.",
      })
      return
    }
    const warehouse = await resolveWarehouse(req.scope)
    if (!warehouse) {
      res.status(400).json({
        message: "Set the Business Location in Settings before booking.",
      })
      return
    }
    const order = await loadOrder(req)
    const dest = order ? bookingDestination(order) : null
    if (!dest) {
      res.status(400).json({
        message:
          "This order has no delivery map pin — Yango cannot geocode an address. Add coordinates first.",
      })
      return
    }
    const blocker = bookingBlocker(warehouse, dest)
    if (blocker) {
      res.status(400).json({ message: blocker })
      return
    }
    const claimPayload = buildClaimPayload(
      warehouse,
      dest,
      { ...merged, delivery_class: merged.delivery_class! } as Parameters<
        typeof buildClaimPayload
      >[2],
      bookingItems(manifestLines(order!.items)),
      {
        id: order!.id,
        display: formatOrderNumber(order!.display_id, order!.created_at, order!.id),
      }
    )

    // ── the money section, single-writer per order ──────────────────────
    // Everything below runs under a per-order lock and works from a FRESH
    // re-read of the assignment: the `assignment` loaded at the top of the
    // request is stale by the time two operators race, and that staleness
    // is exactly how two couriers get dispatched (review 2026-09-04).
    type BookOutcome =
      | { kind: "ok"; assignment: unknown; price: string | null; currency: string | null }
      | { kind: "refused"; status: number; message: string }
    let outcome: BookOutcome
    try {
      outcome = await withBookingLock(req.scope, req.params.id, async () => {
        const [fresh] = await orderOps.listOrderAssignments({ id: assignment.id })
        const start = decideBookingStart(fresh, randomUUID)
        if (start.mode === "booked") {
          return {
            kind: "refused" as const,
            status: 409,
            message: `A courier is already booked for this order (claim ${start.claimId}). Cancel that booking first.`,
          }
        }

        let claimId: string
        if (start.mode === "resume") {
          claimId = start.claimId
        } else {
          // Persist the request_id BEFORE the call so a retry after a
          // network failure reuses it (Yango then returns the same claim).
          await orderOps.updateOrderAssignments({
            id: fresh.id,
            yango_request_id: start.requestId,
            // A previous claim (cancelled/failed) is history now.
            yango_claim_id: null,
            yango_status: null,
            booked_at: null,
          })
          const created = await client.createClaim(claimPayload, start.requestId)
          claimId = created.id
          // Persist the claim id the MOMENT it exists — the review's key
          // fix. From here on a crash anywhere leaves a record the retry
          // can resume (and the operator can cancel), never an orphan.
          await orderOps.updateOrderAssignments({
            id: fresh.id,
            yango_claim_id: created.id,
            yango_status: created.status,
          })
        }

        const ready = await pollUntilOffer(client, claimId)
        const { price, currency } = claimPrice(ready)
        if (ready.status !== "accepted") {
          await client.acceptClaim(ready.id, ready.version)
        }
        // Money is committed here — persist BEFORE anything else can fail.
        await orderOps.updateOrderAssignments({
          id: fresh.id,
          yango_status: "accepted",
          yango_price: price,
          yango_currency: currency,
          booked_at: new Date(),
        })

        let trackingUrl: string | null = null
        try {
          const links = await client.getTrackingLinks(ready.id)
          trackingUrl = links.sharing_url ?? null
        } catch {
          /* non-fatal — the poller fills it in once a courier is assigned */
        }

        // Booking implies scheduling. Non-fatal AFTER accept: a refused
        // Medusa transition must not hide a courier that is already coming.
        let syncNote = ""
        if (fresh.stage !== "scheduled") {
          try {
            await syncMedusaToStage(req.scope, req.params.id, "scheduled", actor.id)
          } catch (e) {
            syncNote = ` · ⚠ stage sync failed: ${(e as Error).message}`
          }
        }
        const updated = await orderOps.updateOrderAssignments({
          id: fresh.id,
          ...merged,
          stage: "scheduled" as const,
          scheduled_at: fresh.scheduled_at ?? new Date(),
          yango_tracking_url: trackingUrl,
        })
        await orderOps.createOrderActivities({
          order_id: req.params.id,
          type: "delivery_booked",
          actor_id: actor.id,
          actor_name: actor.name,
          // "GHS 40.80", not the API's "40.8000 GHS" — the timeline is read
          // by people.
          detail: `${describeDelivery(merged)}${
            price && Number.isFinite(Number(price))
              ? ` · ${currency ?? "GHS"} ${Number(price).toFixed(2)}`
              : ""
          }${syncNote}`,
        })
        return { kind: "ok" as const, assignment: updated, price, currency }
      })
    } catch (e) {
      if (e instanceof MedusaError) {
        res.status(400).json({ message: e.message })
        return
      }
      // 409, not 502: Yango refused (external state), and the admin only
      // renders backend messages for 4xx — a 502 would show the generic
      // "Something went wrong" and hide the reason (seen live 2026-09-03).
      res.status(409).json({ message: yangoMessage(e) })
      return
    }

    if (outcome.kind === "refused") {
      res.status(outcome.status).json({ message: outcome.message })
      return
    }
    res.json({
      assignment: outcome.assignment,
      price: outcome.price,
      currency: outcome.currency,
    })
    return
  }

  // ── cancel an existing booking ────────────────────────────────────────
  if (action === "cancel_booking") {
    const client = resolveYangoClient(req.scope)
    if (!client || !assignment.yango_claim_id) {
      res.status(400).json({ message: "There is no active courier booking." })
      return
    }
    try {
      const info = await client.getCancelInfo(assignment.yango_claim_id)
      if (info.cancel_state === "unavailable") {
        res.status(409).json({
          message:
            "The courier already has the items — this booking can only be cancelled through Yango support.",
        })
        return
      }
      if (info.cancel_state === "paid" && acknowledged_fee !== true) {
        res.status(409).json({
          message: `Cancelling now incurs a fee of ${info.price ?? "?"} ${info.currency ?? "GHS"}.`,
          requires_acknowledgement: true,
          fee: { amount: info.price ?? null, currency: info.currency ?? "GHS" },
        })
        return
      }
      const claim = await client.getClaim(assignment.yango_claim_id)
      await client.cancelClaim({
        id: assignment.yango_claim_id,
        version: claim.version,
        cancel_state: info.cancel_state as "free" | "paid",
      })
      const updated = await orderOps.updateOrderAssignments({
        id: assignment.id,
        yango_status: "cancelled",
        booked_at: null,
      })
      await orderOps.createOrderActivities({
        order_id: req.params.id,
        type: "delivery_booking_cancelled",
        actor_id: actor.id,
        actor_name: actor.name,
        detail:
          info.cancel_state === "paid"
            ? `cancellation fee ${info.price ?? "?"} ${info.currency ?? "GHS"}`
            : "cancelled free of charge",
      })
      res.json({ assignment: updated })
    } catch (e) {
      // 409, not 502: Yango refused (external state), and the admin only
      // renders backend messages for 4xx — a 502 would show the generic
      // "Something went wrong" and hide the reason (seen live 2026-09-03).
      res.status(409).json({ message: yangoMessage(e) })
    }
    return
  }

  // ── save / schedule (no Yango involvement) ────────────────────────────
  if (action === "schedule") {
    const missing = missingForSchedule(merged)
    if (missing) {
      res.status(400).json({ message: missing })
      return
    }
    // Medusa first, stage second — a refused transition must leave the
    // assignment untouched (same ordering rule as the stage route).
    try {
      await syncMedusaToStage(req.scope, req.params.id, "scheduled", actor.id)
    } catch (e) {
      if (e instanceof MedusaError) {
        res.status(400).json({ message: e.message })
        return
      }
      throw e
    }
  }

  const updated = await orderOps.updateOrderAssignments({
    id: assignment.id,
    ...merged,
    ...(action === "schedule"
      ? { stage: "scheduled" as const, scheduled_at: new Date() }
      : {}),
  })

  await orderOps.createOrderActivities({
    order_id: req.params.id,
    type: action === "schedule" ? "delivery_scheduled" : "delivery_updated",
    actor_id: actor.id,
    actor_name: actor.name,
    detail: describeDelivery(merged),
  })

  res.json({ assignment: updated })
}

// ── helpers ────────────────────────────────────────────────────────────────

async function loadOrder(req: AuthenticatedMedusaRequest) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const {
    data: [order],
  } = await query.graph({
    entity: "order",
    filters: { id: req.params.id },
    fields: [
      "id",
      "display_id",
      "created_at",
      "items.title",
      "items.product_title",
      "items.unit_price",
      // Quantity lives on items.detail (items.quantity is undefined via
      // query.graph — the medusa-order-item-quantity gotcha), and metadata
      // is where the platform-fee flag lives; without both, the manifest
      // sent to Yango is 1 of everything plus the fee as a box.
      ...ORDER_ITEM_DETAIL_FIELDS,
      "items.metadata",
      "shipping_address.id",
      "shipping_address.first_name",
      "shipping_address.last_name",
      "shipping_address.phone",
      "shipping_address.address_1",
      "shipping_address.city",
      "shipping_address.metadata",
    ],
  })
  return order ?? null
}

/** Operator-safe wording for a Yango failure — never the raw upstream blob
 *  (YangoApiError.message embeds the full URL and response body; that is a
 *  log line, not a sentence for the dialog). */
function yangoMessage(e: unknown): string {
  if (e instanceof YangoApiError) {
    const code = (e.body as { code?: string } | null)?.code
    // No trailing periods — callers (the dialog's quote panel) compose these
    // into their own sentences and supply the full stop.
    const KNOWN: Record<string, string> = {
      "errors.suitable_offer_not_found":
        "Yango has no courier offer for this route right now — the corporate account may not be fully activated yet",
      "estimating.claim.no_zone_id":
        "Yango does not serve one of these locations — check both map pins",
    }
    if (code && KNOWN[code]) return KNOWN[code]
    // A 400 from Yango is a parse/validation error whose `message` names the
    // offending path ("Parse error at pos 307, path 'requirements.cargo_type'
    // …") — that IS the operator-useful sentence, so pass it through.
    const upstream = (e.body as { message?: string } | null)?.message
    if (e.status === 400 && upstream && upstream !== code) {
      return `Yango rejected the booking: ${upstream.slice(0, 300)}`
    }
    return `Yango refused the request (${e.status}${code ? ` · ${code}` : ""}).`
  }
  return e instanceof Error ? e.message : "Yango request failed."
}
