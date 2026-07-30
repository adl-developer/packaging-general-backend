import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { resolveActor } from "../../../helpers"
import { resolveVariantInventory } from "../../resolve"

/**
 * Place a staff hold on stock.
 *
 * A staff hold is a native Medusa ReservationItem with `line_item_id: null` —
 * that nullability is what lets us tell "committed to an order" from "held by
 * a human" without inventing a parallel model. `description` carries the
 * reason, so a hold can be explained months later.
 *
 * Holding MORE than is available is deliberately permitted for staff holds
 * ONLY — a manufacturer can legitimately commit units still in production
 * before they're physically in stock. Customer checkout is a hard block at
 * zero available (all catalog variants are manage_inventory=true,
 * allow_backorder=false); this route's over-commit allowance does not
 * change that. The UI warns instead of blocking the hold.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const body = (req.body ?? {}) as Record<string, unknown>
  const rawQty = typeof body.quantity === "string" ? Number(body.quantity) : body.quantity
  const reason = typeof body.reason === "string" ? body.reason.trim() : ""

  if (typeof rawQty !== "number" || !Number.isInteger(rawQty) || rawQty <= 0) {
    res.status(400).json({ message: "quantity must be a whole number greater than 0." })
    return
  }
  if (!reason) {
    res.status(400).json({ message: "A reason is required so the hold can be explained later." })
    return
  }

  const { inventoryItemId, locationId } = await resolveVariantInventory(
    req.scope,
    req.params.variantId
  )
  const actor = await resolveActor(req)
  const inventory = req.scope.resolve(Modules.INVENTORY)

  const created = await inventory.createReservationItems([
    {
      inventory_item_id: inventoryItemId,
      location_id: locationId,
      quantity: rawQty,
      line_item_id: null,
      description: reason,
      created_by: actor.id ?? undefined,
      metadata: { held_by_name: actor.name },
      // Without this, Medusa's inventory module refuses to create a
      // reservation once quantity exceeds what's available. That refusal is
      // exactly right for a customer order — checkout is a hard block at
      // zero available — but wrong for a staff hold, where a manufacturer
      // can legitimately commit units still in production. So
      // allow_backorder is set here, and ONLY here: order reservations
      // (created by Medusa's own checkout flow) are untouched and must
      // keep enforcing real stock levels.
      allow_backorder: true,
    },
  ])

  // createReservationItems either returns a one-element array or throws —
  // there is no partial-success case, so no fallback is needed here.
  res.json({ reservation_id: created[0].id })
}
