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

  const existing = await inventory
    .listReservationItems({ id })
    .catch(() => [])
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
