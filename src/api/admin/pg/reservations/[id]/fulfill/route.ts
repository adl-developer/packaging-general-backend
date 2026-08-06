import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { applyDelta } from "../../../inventory/stock-delta"
import { closeReservation, guardStaffHold, loadReservation } from "../../close"

/**
 * Fulfil a staff hold — the held units physically left the warehouse.
 *
 * Stock goes DOWN by the reserved quantity and the hold is closed as
 * "fulfilled". Available is unchanged by design: the units were already
 * withheld from the sellable pool by the reservation, and fulfilling merely
 * converts "reserved" into "gone".
 *
 *     before   stocked 1000, reserved 500 → available 500
 *     after    stocked  500, reserved   0 → available 500
 *
 * Client decision 2026-08-06. Without the stock movement, Fulfil and Release
 * would leave identical numbers behind and the button would be decorative —
 * a control that looks functional but changes nothing.
 *
 * ⚠ ORDER OF OPERATIONS IS DELIBERATE, and it is not a transaction (Medusa
 * exposes no multi-resource rollback). Stock is deducted BEFORE the hold is
 * closed, so a failure between the two leaves the units both deducted and
 * still reserved — i.e. temporarily UNDER-available. The reverse order would
 * fail toward over-available, which is the direction that oversells. Retrying
 * a half-applied fulfil double-deducts, so the message says the stock already
 * moved rather than inviting a blind retry.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const reservation = await loadReservation(req.scope, req.params.id)
  if (!reservation) {
    res.status(404).json({ message: "No such reservation." })
    return
  }

  const guard = guardStaffHold(reservation)
  if (guard && !guard.ok) {
    res.status(guard.status).json({ message: guard.message })
    return
  }
  if (guard?.ok) {
    res.json({ fulfilled: true, already_closed: true })
    return
  }

  const inventory = req.scope.resolve(Modules.INVENTORY)
  const quantity = Number(reservation.quantity ?? 0)

  const levels = await inventory.listInventoryLevels({
    inventory_item_id: reservation.inventory_item_id,
    location_id: reservation.location_id,
  })
  const level = levels?.[0]

  // No level at this location means there is no stocked quantity to deduct
  // from — the hold was placed against units that were never stocked (staff
  // holds are allowed to over-commit; see the reserve route). Closing it is
  // still correct, and clamping at zero is what applyDelta already does.
  let stockedQuantity: number | null = null
  if (level && quantity > 0) {
    stockedQuantity = applyDelta(Number(level.stocked_quantity ?? 0), -quantity)
    // inventory_item_id and location_id are REQUIRED on
    // UpdateInventoryLevelInput per the installed @medusajs/types, not just
    // `id` — omitting them fails to compile.
    await inventory.updateInventoryLevels([
      {
        id: level.id,
        inventory_item_id: reservation.inventory_item_id,
        location_id: reservation.location_id,
        stocked_quantity: stockedQuantity,
      },
    ])
  }

  await closeReservation(req, reservation, "fulfilled")

  res.json({
    fulfilled: true,
    quantity,
    stocked_quantity: stockedQuantity,
  })
}
