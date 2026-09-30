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
import {
  applyMarkup,
  planCheckoutQuote,
  type FallbackReason,
} from "../../../../../../modules/yango-delivery/quote-plan"
import { quoteCurrency } from "../../../../../../modules/yango-delivery/types"
import { buildYangoOptionData } from "../../../../../../utils/yango-option-sync"
import { readBusinessLocation } from "../../../settings/business-location"
import { readDeliveryQuote } from "../../../settings/delivery-quote"
import {
  ORDER_ITEM_DETAIL_FIELDS,
  ORDER_ITEM_WEIGHT_FIELDS,
} from "../../../../../../utils/order-items"
import { formatOrderNumber } from "../../../../../../utils/order-number"
import { yangoCallbackUrl } from "../../../../../../utils/yango-callback"
import { loadOrderFulfillmentMethod } from "../../../../../../utils/pickup-options"
import { resolveActor } from "../../../helpers"
import { syncMedusaToStage } from "../stage/medusa-sync"
import { applyClaimUpdate } from "./claim-sync"
import { confirmationStop } from "./confirmation-code"
import {
  addressEditBlocker,
  describeAddressChanges,
  planAddressUpdate,
  quoteContextFromOrder,
  type StoredAddress,
} from "./delivery-address"
import {
  deliveryBodySchema,
  describeDelivery,
  withNowPickup,
  missingForSchedule,
} from "./delivery-details"
import {
  BookingRefusedError,
  bookingBlocker,
  bookingDestination,
  bookingItems,
  buildClaimPayload,
  buildQuotePayload,
  cancelFeeDecision,
  claimPrice,
  decideBookingStart,
  formatFee,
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
 *   refresh_status → read claims/info NOW (instead of waiting for the
 *                    5-minute poller) and apply it through the same
 *                    claim-sync the poller uses: status, courier/ETA
 *                    snapshot, tracking link, forward-only stage moves.
 *   confirmation_code → read-only: the courier's handover code for the
 *                    claim's current stop { stop, code, attempts, status };
 *                    code null when Yango has none (never stored or logged).
 *   cancel_booking → quickstart cancel: cancel-info first; free cancels run;
 *                    paid ones 409 with the fee until the operator resends
 *                    acknowledged_fee {amount, currency} — honoured only for
 *                    that amount or less, since Yango re-prices every call
 *                    (`cancelFeeDecision`); couriers already carrying items
 *                    are support-only ("unavailable").
 *   update_address → staff edit the destination (recipient, phone, address,
 *                    instructions, pin) on the order's shipping address.
 *                    Refused for pickup, delivered, cancelled, or while a
 *                    courier is booked. The fee is never changed; a moved
 *                    pin returns { fee: { paid, estimate, basis, note } }.
 *
 * Open to every authenticated portal user like the stage route — booking
 * spends the CLIENT's Yango balance, which every operator is trusted with;
 * only order-money (refunds) stays role-gated. ⚠ Recorded as a client
 * policy decision still pending (review 2026-09-04): Business Location is
 * admin-only while spending the balance is not.
 *
 * Book and cancel_booking run under the same per-order lock with a fresh
 * re-read of the assignment; set_pin refuses while a claim is live (a courier
 * is already driving to the old pin).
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
  const { action, delivery, acknowledged_fee, pin, address } = parsed.data

  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
  // Independent reads — one round trip, not two in series.
  const [actor, assignment] = await Promise.all([
    resolveActor(req),
    orderOps.ensureAssignment(req.params.id),
  ])
  // Customer self-pickup (2026-09-22): the customer is collecting it, so
  // there is nothing to schedule, quote or book. The portal hides the dialog
  // for these orders; this is the API-side guarantee.
  const fulfillment = await loadOrderFulfillmentMethod(
    req.scope.resolve(ContainerRegistrationKeys.QUERY),
    req.params.id
  )

  // ── destination edit (2026-09-24) ─────────────────────────────────────
  // Staff correct the customer's delivery address / phone / pin in place on
  // the order's shipping address. Under the booking lock with a fresh
  // re-read, so it can't interleave with a courier being booked to the old
  // destination. The delivery fee the customer paid is never changed; when
  // the pin moves, the response carries what checkout would charge today.
  if (action === "update_address") {
    if (!address) {
      res.status(400).json({ message: "Missing the delivery address." })
      return
    }
    type EditOutcome =
      | { kind: "refused"; status: number; message: string }
      | { kind: "ok"; changed: boolean; pinMoved: boolean; order: Awaited<ReturnType<typeof loadOrder>> }
    let outcome: EditOutcome
    try {
      outcome = await withBookingLock(req.scope, req.params.id, async () => {
      const [fresh] = await orderOps.listOrderAssignments({ id: assignment.id })
      const blocker = addressEditBlocker({
        stage: fresh.stage,
        fulfillment,
        bookingLive: decideBookingStart(fresh, () => "").mode !== "create",
      })
      if (blocker) return { kind: "refused" as const, status: 409, message: blocker }
      const order = await loadOrder(req)
      const current = order?.shipping_address as StoredAddress | null | undefined
      if (!current?.id) {
        return {
          kind: "refused" as const,
          status: 400,
          message: "This order has no delivery address to edit.",
        }
      }
      const plan = planAddressUpdate(current, address)
      if (!plan) return { kind: "ok" as const, changed: false, pinMoved: false, order }
      await req.scope.resolve(Modules.ORDER).updateOrderAddresses([plan.update])
      await orderOps.createOrderActivities({
        order_id: req.params.id,
        type: "delivery_updated",
        actor_id: actor.id,
        actor_name: actor.name,
        detail: describeAddressChanges(plan.changes),
      })
      return { kind: "ok" as const, changed: true, pinMoved: plan.pinMoved, order }
      })
    } catch (e) {
      // Lock busy: a courier is being booked or cancelled right now.
      if (e instanceof BookingRefusedError) {
        res.status(409).json({ message: e.message })
        return
      }
      throw e
    }
    if (outcome.kind === "refused") {
      res.status(outcome.status).json({ message: outcome.message })
      return
    }
    const fee =
      outcome.pinMoved && address.pin && outcome.order
        ? await estimateDeliveryFee(req, outcome.order, address.pin)
        : null
    res.json({ ok: true, changed: outcome.changed, fee })
    return
  }

  if (assignment.stage === "cancelled") {
    res.status(400).json({
      message: "This order is cancelled, so delivery cannot be set up.",
    })
    return
  }
  if (fulfillment === "pickup") {
    res.status(409).json({
      message:
        "This is a pickup order. The customer collects it, so there is no delivery to set up.",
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
    // NOT NULL column, default OFF (user, 2026-09-30).
    confirmation_codes: pick("confirmation_codes") ?? false,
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
    // A live claim was booked FOR the current pin — moving it now would
    // leave the courier driving to the old one while our record says the
    // new. Cancel the booking first (the dialog hides the map while booked;
    // this is the API-level guard behind it).
    if (decideBookingStart(assignment, () => "").mode !== "create") {
      res.status(409).json({
        message:
          "A courier is booked against the current pin. Cancel the booking before moving it.",
      })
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
    // Overwriting an existing (unbooked) pin is a legitimate correction —
    // but the timeline must say it was a MOVE, with the pin it replaced.
    const prevLat = Number(existingMeta.lat ?? existingMeta.latitude)
    const prevLng = Number(existingMeta.lng ?? existingMeta.longitude ?? existingMeta.lon)
    const hadPin = Number.isFinite(prevLat) && Number.isFinite(prevLng)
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
      detail: hadPin
        ? `moved the delivery map pin from (${prevLat.toFixed(5)}, ${prevLng.toFixed(5)}) to (${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)})`
        : `set the delivery map pin (${pin.lat.toFixed(5)}, ${pin.lng.toFixed(5)})`,
    })
    res.json({ ok: true, pin })
    return
  }

  // ── read-only quote ───────────────────────────────────────────────────
  if (action === "quote") {
    const client = resolveYangoClient(req.scope)
    const [warehouse, order] = await Promise.all([
      resolveWarehouse(req.scope),
      loadOrder(req),
    ])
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
          manifestLines(order!.items)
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
      res.json({ enabled: true, price: null, currency: null, error: yangoMessage(req, e) })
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
    const [warehouse, order] = await Promise.all([
      resolveWarehouse(req.scope),
      loadOrder(req),
    ])
    if (!warehouse) {
      res.status(400).json({
        message: "Set the Business Location in Settings before booking.",
      })
      return
    }
    const dest = order ? bookingDestination(order) : null
    if (!dest) {
      res.status(400).json({
        message:
          "This order has no delivery map pin, and Yango cannot geocode an address. Add coordinates first.",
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
      },
      // Yango pings this on every status change (seconds, not the poller's
      // 5 minutes). Null when the backend has no public https URL.
      yangoCallbackUrl()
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
            // A previous claim (cancelled/failed) is history now — including
            // its courier snapshot, or the new banner would open on the OLD
            // claim's "checked" time (seen live 2026-09-14).
            yango_claim_id: null,
            yango_status: null,
            yango_progress: null,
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
        // `bookedAt` is also what a "now" pickup reads as (date + time).
        const bookedAt = new Date()
        await orderOps.updateOrderAssignments({
          id: fresh.id,
          yango_status: "accepted",
          yango_price: price,
          yango_currency: currency,
          booked_at: bookedAt,
        })
        const booked = withNowPickup(merged, bookedAt)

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
          ...booked,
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
          detail: `${describeDelivery(booked, { bookedAt })}${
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
      res.status(409).json({ message: yangoMessage(req, e) })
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

  // ── refresh the courier state on demand ───────────────────────────────
  if (action === "refresh_status") {
    const client = resolveYangoClient(req.scope)
    if (!client || !assignment.yango_claim_id) {
      res.status(400).json({ message: "There is no courier booking to refresh." })
      return
    }
    try {
      const claim = await client.getClaim(assignment.yango_claim_id)
      const result = await applyClaimUpdate({
        container: req.scope,
        orderOps,
        assignment,
        claim,
        client,
      })
      const [updated] = await orderOps.listOrderAssignments({ id: assignment.id })
      res.json({ assignment: updated, status: result.status, changed: result.statusChanged })
    } catch (e) {
      res.status(409).json({ message: yangoMessage(req, e) })
    }
    return
  }

  // ── the courier's handover code (read-only) ───────────────────────────
  // Yango asks the courier for a code at each stop and texts it to that
  // stop's contact; on 2026-09-29 the pickup text never arrived and the
  // rider could not start. The banner shows the code instead. Read live,
  // never stored or logged: it is a proof-of-handover secret.
  if (action === "confirmation_code") {
    const client = resolveYangoClient(req.scope)
    const claimId = assignment.yango_claim_id
    if (!client || !claimId) {
      res.status(400).json({ message: "There is no courier booking for this order." })
      return
    }
    res.setHeader("Cache-Control", "no-store")
    // Booked with codes switched off (the form is locked while booked, so
    // the stored value is what the claim was created with): nothing to fetch.
    if (assignment.confirmation_codes !== true) {
      res.json({ stop: null, code: null, codes_off: true })
      return
    }
    try {
      // The code endpoint answers for the CURRENT stop only; the live status
      // says which stop that is (the stored one can lag the webhook).
      const claim = await client.getClaim(claimId)
      const stop = confirmationStop(claim.status)
      if (!stop) {
        res.json({ stop: null, code: null, status: claim.status })
        return
      }
      try {
        const { code, attempts } = await client.getConfirmationCode(claimId)
        res.json({ stop, code: code || null, attempts: attempts ?? null, status: claim.status })
      } catch (e) {
        // 404 = Yango has no code for this stop (yet, or not via the API).
        if (e instanceof YangoApiError && e.status === 404) {
          res.json({ stop, code: null, status: claim.status })
          return
        }
        throw e
      }
    } catch (e) {
      res.status(409).json({ message: yangoMessage(req, e) })
    }
    return
  }

  // ── cancel an existing booking ────────────────────────────────────────
  if (action === "cancel_booking") {
    const client = resolveYangoClient(req.scope)
    if (!client || !assignment.yango_claim_id) {
      res.status(400).json({ message: "There is no active courier booking." })
      return
    }
    type CancelOutcome =
      | { kind: "ok"; assignment: unknown }
      | { kind: "refused"; status: number; body: Record<string, unknown> }
    let outcome: CancelOutcome
    try {
      // Same lock as Book, same fresh re-read: a cancel racing a resume (or
      // a second cancel) must see the claim the other writer left behind.
      outcome = await withBookingLock(req.scope, req.params.id, async () => {
        const [fresh] = await orderOps.listOrderAssignments({ id: assignment.id })
        const claimId = fresh?.yango_claim_id
        if (!claimId) {
          return {
            kind: "refused" as const,
            status: 400,
            body: { message: "There is no active courier booking." },
          }
        }
        const info = await client.getCancelInfo(claimId)
        const decision = cancelFeeDecision(info, acknowledged_fee)
        if (decision.kind === "unavailable") {
          return {
            kind: "refused" as const,
            status: 409,
            body: {
              message:
                "The courier already has the items, so this booking can only be cancelled through Yango support.",
            },
          }
        }
        if (decision.kind === "acknowledge") {
          return {
            kind: "refused" as const,
            status: 409,
            body: {
              message: decision.changed
                ? `The cancellation fee has changed to ${formatFee(decision.fee)} since you were asked. Confirm again to proceed.`
                : `Cancelling now incurs a fee of ${formatFee(decision.fee)}.`,
              requires_acknowledgement: true,
              fee_changed: decision.changed,
              fee: decision.fee,
            },
          }
        }
        const claim = await client.getClaim(claimId)
        await client.cancelClaim({
          id: claimId,
          version: claim.version,
          cancel_state: decision.state,
        })
        const updated = await orderOps.updateOrderAssignments({
          id: fresh.id,
          yango_status: "cancelled",
          booked_at: null,
        })
        await orderOps.createOrderActivities({
          order_id: req.params.id,
          type: "delivery_booking_cancelled",
          actor_id: actor.id,
          actor_name: actor.name,
          detail:
            decision.state === "paid"
              ? `cancellation fee ${formatFee(decision.fee)}`
              : "cancelled free of charge",
        })
        return { kind: "ok" as const, assignment: updated }
      })
    } catch (e) {
      // 409, not 502: Yango refused (external state), and the admin only
      // renders backend messages for 4xx — a 502 would show the generic
      // "Something went wrong" and hide the reason (seen live 2026-09-03).
      res.status(409).json({ message: yangoMessage(req, e) })
      return
    }
    if (outcome.kind === "refused") {
      res.status(outcome.status).json(outcome.body)
      return
    }
    res.json({ assignment: outcome.assignment })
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
      // Real unit weights for the quote + claim manifest (2026-09-18).
      ...ORDER_ITEM_WEIGHT_FIELDS,
      "items.metadata",
      // Dimensions for the fee estimate after an address edit — the checkout
      // quote planner sends them when all three are present.
      "items.variant.length",
      "items.variant.width",
      "items.variant.height",
      // What the customer was charged for delivery (ex-VAT), for the
      // "customer paid" side of the estimate.
      "shipping_methods.amount",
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

export type DeliveryFeeEstimate = {
  currency: "GHS"
  /** Delivery charged at checkout, before VAT (null if the order has none). */
  paid: number | null
  /** What checkout would charge for the new pin today, before VAT. */
  estimate: number | null
  /** "quote" = live Yango price + markup; "flat" = the configured fallback
   *  fee checkout would charge (quotes off, unweighed item, over the ladder,
   *  no token). null when the estimate failed. */
  basis: "quote" | "flat" | null
  note: string | null
}

/**
 * Price the NEW pin exactly the way checkout priced the original: the same
 * option config (built from store settings, as the option sync does), the
 * same planner, the same markup. Never throws and never writes; the order
 * total stays what the customer paid.
 */
async function estimateDeliveryFee(
  req: AuthenticatedMedusaRequest,
  order: NonNullable<Awaited<ReturnType<typeof loadOrder>>>,
  pin: { lat: number; lng: number }
): Promise<DeliveryFeeEstimate> {
  const methods = ((order as { shipping_methods?: Array<{ amount?: unknown } | null> }).shipping_methods ?? [])
    .map((m) => Number(m?.amount))
    .filter((n) => Number.isFinite(n))
  const paid = methods.length ? Math.round(methods.reduce((a, b) => a + b, 0) * 100) / 100 : null
  try {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data: stores } = await query.graph({ entity: "store", fields: ["id", "metadata"] })
    const metadata = (stores[0]?.metadata as Record<string, unknown> | null) ?? null
    const plan = planCheckoutQuote(
      buildYangoOptionData(null, readDeliveryQuote(metadata), readBusinessLocation(metadata).location),
      quoteContextFromOrder(
        (order as { items?: Parameters<typeof quoteContextFromOrder>[0] }).items,
        pin
      )
    )
    if (plan.kind === "fallback") {
      return { currency: "GHS", paid, estimate: plan.fee, basis: "flat", note: FLAT_NOTE[plan.reason] ?? null }
    }
    const client = resolveYangoClient(req.scope)
    if (!client) {
      return { currency: "GHS", paid, estimate: plan.fee, basis: "flat", note: "Yango is not configured, so checkout charges the flat fee." }
    }
    const res = await client.checkPrice(plan.payload, { timeoutMs: 10_000, retry: false })
    const raw = Number(res.price)
    if (!Number.isFinite(raw)) throw new Error(`non-numeric price ${JSON.stringify(res.price)}`)
    return { currency: "GHS", paid, estimate: applyMarkup(raw, plan.markupPercent), basis: "quote", note: null }
  } catch (e) {
    return { currency: "GHS", paid, estimate: null, basis: null, note: yangoMessage(req, e) }
  }
}

const FLAT_NOTE: Partial<Record<FallbackReason, string>> = {
  disabled: "Live delivery quotes are switched off, so checkout charges the flat fee.",
  no_warehouse: "The Business Location is not set, so checkout charges the flat fee.",
  unweighed_line: "An item has no weight, so checkout charges the flat fee.",
  over_ladder: "The order is heavier than the delivery ladder covers, so checkout charges the flat fee.",
  no_config: "Delivery quotes are not configured, so checkout charges the flat fee.",
}

/** Operator-safe wording for a failure in the Yango path — never the raw
 *  upstream blob (YangoApiError.message embeds the full URL and response
 *  body; that is a log line, not a sentence for the dialog), and never an
 *  arbitrary internal error's text either: only refusals WRITTEN for the
 *  operator (`BookingRefusedError`, Medusa's own messages) pass through;
 *  anything else is logged here and replaced by a generic sentence. */
function yangoMessage(req: AuthenticatedMedusaRequest, e: unknown): string {
  if (e instanceof BookingRefusedError) return e.message
  if (e instanceof MedusaError) return e.message
  if (e instanceof YangoApiError) {
    const code = (e.body as { code?: string } | null)?.code
    // No trailing periods — callers (the dialog's quote panel) compose these
    // into their own sentences and supply the full stop.
    const KNOWN: Record<string, string> = {
      // Was "…the corporate account may not be fully activated yet", which
      // sent the PG team hunting an account problem that doesn't exist (the
      // account has been live since 2026-09-03). Yango returns this whenever
      // no driver offers that class (or cargo size) on the route right now.
      "errors.suitable_offer_not_found":
        "Yango has no driver available for this delivery class right now",
      "estimating.claim.no_zone_id":
        "Yango does not serve one of these locations; check both map pins",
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
  req.scope
    .resolve(ContainerRegistrationKeys.LOGGER)
    .error?.(
      `[yango] delivery action failed for order ${req.params.id}: ${
        e instanceof Error ? (e.stack ?? e.message) : String(e)
      }`
    )
  return "The delivery request failed on our side. Nothing was booked or cancelled. Try again, and contact support if it keeps happening."
}
