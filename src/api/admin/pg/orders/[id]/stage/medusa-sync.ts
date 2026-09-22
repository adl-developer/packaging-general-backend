import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  cancelOrderFulfillmentWorkflow,
  createOrderFulfillmentWorkflow,
  createOrderShipmentWorkflow,
  markOrderFulfillmentAsDeliveredWorkflow,
} from "@medusajs/medusa/core-flows"
import type { OrderStage } from "../../../../../../modules/order-ops/models/order-assignment"
import { cancelOrderNoRefundWorkflow } from "../../../../../../workflows/cancel-order-no-refund"
import { READY_FOR_PICKUP_EVENT } from "../../../../../../utils/order-status-events"
import { checkOrderCancelAllowed } from "./cancel-guard"
import { partitionFulfillmentItems, silentFor } from "./fulfillment-items"

/**
 * Drive Medusa's NATIVE order/fulfillment state from an order-ops stage move,
 * so a single click in the ops dashboard keeps everything downstream in sync:
 *
 *   in_progress        → create fulfillment      (order.fulfillment_created → "processing" email/SMS)
 *   ready_for_delivery → ensure fulfillment, SILENT (packed, awaiting scheduling — nothing has moved)
 *   scheduled          → ensure fulfillment, SILENT (courier booked for a future pickup)
 *   ready_for_pickup   → ensure fulfillment, SILENT, then emit
 *                        pg.order.ready_for_pickup → "ready for pickup" email/SMS
 *                        (customer self-pickup, 2026-09-22 — Medusa has no
 *                        native event for it; pickup orders then go straight
 *                        to `delivered`, told to the customer as "collected")
 *   in_transit         → mark shipped            (shipment.created          → "shipped" email/SMS)
 *   delivered          → mark delivered          (delivery.created          → "delivered" email/SMS)
 *   cancelled          → cancel order            (order.canceled            → "canceled" email/SMS)
 *   new                → no-op (advisory undo of a mis-click; Medusa actions
 *                        are one-way and are simply skipped if already done)
 *
 * ⚠ Behavior change 2026-08-18 (delivery-scheduling flow, Figma 4242:3040):
 * the "shipped" notification moved from ready_for_delivery to in_transit —
 * it now fires when the courier actually leaves, not when the goods are
 * packed. ready_for_delivery and scheduled are internal states with no
 * customer-visible event of their own.
 *
 * Each action is a catch-up: skipping stages still lands the order in the
 * right Medusa state (e.g. jumping new → delivered creates the fulfillment
 * silently — no_notification, which both status subscribers honor — then
 * marks it delivered, so the customer only gets ONE email: the stage the
 * operator actually chose).
 *
 * Idempotent by inspection: every action checks current Medusa state first,
 * so re-running a stage move (or racing the Yango poll job, which drives the
 * same shipped/delivered workflows) never double-fires an event.
 *
 * ⚠ When the Yango fulfillment provider goes live, createOrderFulfillmentWorkflow
 * will call the provider and BOOK A COURIER — revisit whether `in_progress`
 * (production started) is still the right moment to create the fulfillment.
 *
 * Throws MedusaError on impossible transitions (e.g. cancelling a shipped
 * order) — the route surfaces that as a 400 and leaves the stage unchanged.
 *
 * `opts.refundSettled` is the /cancel route saying "I have already decided and
 * recorded what happens to the money on this order". It skips the money guard
 * below and NOTHING else. No other caller may pass it — see `cancel-guard.ts`.
 */
export async function syncMedusaToStage(
  container: MedusaContainer,
  orderId: string,
  stage: OrderStage,
  actorId: string | null,
  opts: { refundSettled?: boolean } = {}
): Promise<void> {
  if (stage === "new") {
    return
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const {
    data: [order],
  } = await query.graph({
    entity: "order",
    filters: { id: orderId },
    fields: [
      "id",
      "status",
      "items.id",
      // ⚠ quantity lives on items.detail, not items (see the
      // medusa-order-item-quantity-gotcha memory / order-status-email.ts)
      "items.detail.quantity",
      "items.detail.fulfilled_quantity",
      // Service lines (platform fee) are requires_shipping=false and MUST go
      // in their own fulfillment — see fulfillment-items.ts.
      "items.requires_shipping",
      "fulfillments.id",
      "fulfillments.canceled_at",
      "fulfillments.shipped_at",
      "fulfillments.delivered_at",
      "fulfillments.requires_shipping",
    ],
  })
  if (!order) {
    return
  }

  type FulfillmentState = {
    id: string
    shipped_at?: Date | string | null
    delivered_at?: Date | string | null
    canceled_at?: Date | string | null
    /** false = service-line fulfillment (platform fee): progressed silently. */
    requires_shipping?: boolean | null
  }
  const active: FulfillmentState[] = (order.fulfillments ?? []).flatMap(
    (f): FulfillmentState[] =>
      f && !f.canceled_at
        ? [
            {
              id: f.id,
              shipped_at: f.shipped_at,
              delivered_at: f.delivered_at,
              canceled_at: f.canceled_at,
              requires_shipping: f.requires_shipping,
            },
          ]
        : []
  )

  /**
   * Existing active fulfillments, or create one covering every unfulfilled
   * item. `silent` suppresses the "processing" email/SMS — used when the
   * creation is only a catch-up on the way to a later stage, so the customer
   * hears about the state they're actually in, not the skipped one.
   */
  const ensureFulfillment = async (
    silent = false
  ): Promise<FulfillmentState[]> => {
    if (active.length) {
      return active
    }
    // Medusa refuses a fulfillment mixing shippable goods with non-shippable
    // lines, so the platform-fee service line gets its own — always silent,
    // the goods fulfillment is the one that talks to the customer.
    const { goods, services } = partitionFulfillmentItems(order.items)
    const created: FulfillmentState[] = []
    for (const [items, requires_shipping] of [
      [goods, true],
      [services, false],
    ] as const) {
      if (!items.length) continue
      const { result } = await createOrderFulfillmentWorkflow(container).run({
        input: {
          order_id: order.id,
          items: [...items],
          created_by: actorId ?? undefined,
          no_notification: silentFor({ requires_shipping }, silent),
        },
      })
      created.push({
        id: result.id,
        shipped_at: null,
        delivered_at: null,
        requires_shipping,
      })
    }
    return created
  }

  switch (stage) {
    case "in_progress": {
      await ensureFulfillment()
      return
    }

    case "ready_for_delivery":
    case "scheduled": {
      // Packed / courier booked — internal states. The fulfillment exists so
      // stock and reservations settle, but the customer hears nothing until
      // the goods actually move (in_transit).
      await ensureFulfillment(true)
      return
    }

    case "ready_for_pickup": {
      await ensureFulfillment(true)
      // Only the operator's click reaches here (the stage route refuses the
      // move for delivery orders), so one click = one "come and collect"
      // message. Re-marking after an undo sends it again, deliberately: the
      // operator is telling the customer again.
      const eventBus = container.resolve(Modules.EVENT_BUS)
      await eventBus.emit({
        name: READY_FOR_PICKUP_EVENT,
        data: { id: order.id },
      })
      return
    }

    case "in_transit": {
      const fulfillments = await ensureFulfillment(true)
      for (const f of fulfillments) {
        if (f.shipped_at) continue
        // items: [] → Medusa ships the fulfillment's full contents (same
        // shorthand the Yango poll job uses).
        await createOrderShipmentWorkflow(container).run({
          input: {
            order_id: order.id,
            fulfillment_id: f.id,
            items: [],
            created_by: actorId ?? undefined,
            // The fee fulfillment ships silently; one "shipped" SMS/email.
            no_notification: silentFor(f, false),
          },
        })
      }
      return
    }

    case "delivered": {
      const fulfillments = await ensureFulfillment(true)
      for (const f of fulfillments) {
        if (f.delivered_at) continue
        await markOrderFulfillmentAsDeliveredWorkflow(container).run({
          input: {
            orderId: order.id,
            fulfillmentId: f.id,
            // Same rule: the fee fulfillment's delivery never notifies.
            no_notification: silentFor(f, false),
          },
        })
      }
      return
    }

    case "cancelled": {
      if (order.status === "canceled") {
        return
      }

      // ⚠ MONEY GATE — see cancel-guard.ts for the full reasoning. In short: a
      // bare stage chip must never be the thing that decides what happens to a
      // paid order's money. Skipped only for the /cancel route, which has
      // already made and recorded that decision. Placed in the sync (not the
      // route) so every caller — the stage route and anything added later — is
      // covered by default. Unpaid orders are unaffected and still cancel.
      if (!opts.refundSettled) {
        const {
          data: [money],
        } = await query.graph({
          entity: "order",
          filters: { id: orderId },
          fields: [
            "id",
            "payment_collections.captured_amount",
            "payment_collections.refunded_amount",
          ],
        })
        // Summed across ALL collections: any captured money anywhere on the
        // order is enough to make cancelling a refund action.
        const collections = (money?.payment_collections ?? []) as {
          captured_amount?: number | string | null
          refunded_amount?: number | string | null
        }[]
        const decision = checkOrderCancelAllowed({
          capturedAmount: collections.reduce(
            (sum, c) => sum + Number(c?.captured_amount ?? 0),
            0
          ),
          refundedAmount: collections.reduce(
            (sum, c) => sum + Number(c?.refunded_amount ?? 0),
            0
          ),
        })
        if (!decision.allowed) {
          // NOT_ALLOWED → the stage route's `respondSyncError` turns this into
          // a 400 carrying the reason, exactly like Medusa's own refusals.
          throw new MedusaError(MedusaError.Types.NOT_ALLOWED, decision.reason)
        }
      }

      // Cancelling refuses an order with live fulfillments, and a SHIPPED
      // fulfillment cannot be cancelled at all — so un-shipped ones are
      // cancelled here, and a shipped one makes the cancel workflow throw
      // NOT_ALLOWED, which the route reports back to the operator.
      for (const f of active) {
        if (f.shipped_at) continue
        await cancelOrderFulfillmentWorkflow(container).run({
          input: {
            order_id: order.id,
            fulfillment_id: f.id,
            canceled_by: actorId ?? undefined,
          },
        })
      }
      // ⚠ NOT Medusa's `cancelOrderWorkflow` — that one refunds every captured
      // payment as a side effect, overriding whatever the operator chose. See
      // the header of `workflows/cancel-order-no-refund.ts`.
      await cancelOrderNoRefundWorkflow(container).run({
        input: { order_id: order.id, canceled_by: actorId ?? undefined },
      })
      return
    }
  }
}
