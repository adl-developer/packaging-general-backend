import type { AuthenticatedMedusaRequest } from "@medusajs/framework/http"
import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { resolveActor } from "../helpers"
import {
  CLOSED_AT_KEY,
  CLOSED_BY_KEY,
  OUTCOME_KEY,
  type ReservationOutcome,
} from "./aggregate"

/**
 * Closing a reservation — the one implementation behind both Release and
 * Fulfill.
 *
 * ## Soft delete, not delete
 *
 * `softDeleteReservationItems` frees the reserved quantity exactly like
 * `deleteReservationItems` does — both call the same
 * `adjustInventoryLevelsForReservationsDeletion` — but it leaves the row (and
 * its metadata) behind. That history is what makes the Reservations screen's
 * status filter and its "Fulfilled / Released" counter real rather than
 * decorative.
 *
 * ⚠ This CHANGED the behaviour of releasing a hold, which hard-deleted until
 * 2026-08-06. Nothing reads reservations without an explicit
 * `withDeleted: true`, because Medusa's soft-delete filter is
 * `default: true` (@medusajs/utils mikro-orm-soft-deletable-filter) — so the
 * Inventory screen's `reserved` figure, which walks
 * `variants.inventory.reservation_items` through query.graph, is untouched by
 * the rows now left behind. Do NOT add `withDeleted` there.
 */

export type CloseFailure =
  | { ok: false; status: 400 | 404; message: string }
export type CloseSuccess = { ok: true; already_closed?: true }

type Reservation = {
  id: string
  inventory_item_id: string
  location_id: string
  quantity: unknown
  line_item_id?: string | null
  /** The staff hold's reason, as typed in Reserve. */
  description?: string | null
  metadata?: Record<string, unknown> | null
  deleted_at?: Date | string | null
}

/**
 * Load a reservation INCLUDING soft-deleted ones.
 *
 * `withDeleted` matters for idempotency: without it an already-closed
 * reservation is indistinguishable from one that never existed, and a
 * double-click would report "not found" for something the operator just
 * successfully closed.
 */
export async function loadReservation(
  scope: MedusaContainer,
  id: string
): Promise<Reservation | null> {
  const inventory = scope.resolve(Modules.INVENTORY)
  // listReservationItems resolves to [] for "no match" — it never throws a
  // not-found error, so [] is the only legitimate "no such reservation"
  // signal. A genuine exception (dead DB connection, container resolution
  // failure) must propagate rather than be folded into a 404.
  const found = await inventory.listReservationItems(
    { id },
    { withDeleted: true }
  )
  return (found?.[0] as Reservation | undefined) ?? null
}

/**
 * Stamp the outcome, then soft-delete.
 *
 * Order matters: the stamp is a plain metadata update on a LIVE row, which is
 * the cheap, reversible half. If the soft-delete then fails, the reservation
 * is still holding its stock and merely carries a stray outcome key that the
 * next successful close overwrites — the safe direction. Stamping after the
 * delete would instead mean a closed reservation could permanently read as
 * "closed" with no outcome.
 *
 * ⚠ A metadata-only update is safe against Medusa's reservation-update
 * arithmetic: `updateReservationItems_` guards its level adjustments with
 * `isDefined(update.quantity)` / `isDefined(update.location_id)`, so passing
 * neither leaves `reserved_quantity` alone. Do not add `quantity` here.
 */
export async function closeReservation(
  req: AuthenticatedMedusaRequest,
  reservation: Reservation,
  outcome: ReservationOutcome
): Promise<void> {
  const inventory = req.scope.resolve(Modules.INVENTORY)
  const actor = await resolveActor(req)

  await inventory.updateReservationItems([
    {
      id: reservation.id,
      metadata: {
        ...(reservation.metadata ?? {}),
        [OUTCOME_KEY]: outcome,
        [CLOSED_AT_KEY]: new Date().toISOString(),
        [CLOSED_BY_KEY]: actor.name,
      },
    },
  ])

  await inventory.softDeleteReservationItems([reservation.id])
}

/**
 * The refusals shared by Release and Fulfill, in one place so the two routes
 * cannot drift on what they allow.
 *
 * Returns `null` when the reservation may be closed.
 */
export function guardStaffHold(
  reservation: Reservation
): CloseFailure | { ok: true; already_closed: true } | null {
  if (reservation.deleted_at) {
    // Idempotent: the caller's intent (that this hold be closed) is already
    // satisfied. Reporting an error here would make a retry after a flaky
    // network look like a failure.
    return { ok: true, already_closed: true }
  }
  if (reservation.line_item_id) {
    return {
      ok: false,
      status: 400,
      message:
        "That reservation belongs to a customer order. Fulfil or cancel the order instead; releasing it here would free stock the customer has already paid for.",
    }
  }
  return null
}
