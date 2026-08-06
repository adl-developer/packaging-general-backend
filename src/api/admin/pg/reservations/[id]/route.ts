import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { closeReservation, guardStaffHold, loadReservation } from "../close"

/**
 * Release a staff hold — the units were never going to leave, so the stock
 * goes straight back into the sellable pool.
 *
 * Refuses to touch a reservation that belongs to an order: deleting one of
 * those would silently free stock a customer has already paid for. Idempotent:
 * an already-closed hold reports success, because the caller's intent is
 * satisfied.
 *
 * ⚠ MOVED from `/admin/pg/inventory/reservations/:id` on 2026-08-06, and
 * upgraded from a hard delete to the stamp-then-soft-delete in ../close.ts so
 * the release survives as history. The Inventory screen's Release button calls
 * this same route — there is one release implementation, not two.
 */
export async function DELETE(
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
    res.json({ released: true, already_closed: true })
    return
  }

  await closeReservation(req, reservation, "released")
  res.json({ released: true })
}
