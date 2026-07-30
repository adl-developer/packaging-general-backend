import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"

/**
 * Release a staff hold.
 *
 * Refuses to touch a reservation that belongs to an order — deleting one of
 * those would silently free stock a customer has already paid for. Idempotent:
 * an already-deleted hold reports success, because the caller's intent (that
 * the hold be gone) is satisfied.
 */
export async function DELETE(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const inventory = req.scope.resolve(Modules.INVENTORY)
  const id = req.params.id

  // listReservationItems resolves to [] for "no match" — it never throws a
  // not-found error. That empty array is therefore the ONLY legitimate
  // "already gone" signal. A genuine exception here (dead DB connection,
  // container resolution failure, etc.) must propagate as a real error
  // instead of being folded into the same 200 response — otherwise the
  // caller is told a hold was released when the lookup never even ran, and
  // the stock stays reserved while the operator believes it is free.
  const existing = await inventory.listReservationItems({ id })
  const reservation = existing?.[0]

  if (!reservation) {
    res.json({ released: true, already_gone: true })
    return
  }
  if (reservation.line_item_id) {
    res.status(400).json({
      message: "That reservation belongs to an order and cannot be released here.",
    })
    return
  }

  await inventory.deleteReservationItems([id])
  res.json({ released: true })
}
