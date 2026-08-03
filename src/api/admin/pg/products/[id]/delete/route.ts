import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { deleteProductsWorkflow } from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../../helpers"
import { roleAtLeast } from "../../../roles"

/**
 * Permanently delete a product.
 *
 * POST, not DELETE: this route lives under `.../[id]/delete` so the framework
 * loader keeps it distinct from `[id]/route.ts`, which already owns GET and
 * POST for the product itself.
 *
 * ⚠ WHAT SURVIVES AND WHAT DOES NOT.
 *
 * Survives — order history. Order lines snapshot their title, price and
 * options at purchase time, so past orders, invoices and emails keep
 * rendering exactly as before.
 *
 * Does NOT survive — the variants, their inventory items, and every stocked
 * quantity and staff hold on them. Open carts holding a deleted variant go
 * stale. None of that can be undone from this portal.
 *
 * The reservation clear below mirrors `import-catalog.ts`'s
 * `deleteProductsClearingReservations`: `deleteProductsWorkflow` REFUSES to
 * remove an inventory item that has reservations ("Cannot remove following
 * inventory item(s) since they have reservations"), and orders placed against
 * this product hold exactly those. Without clearing them first, deleting any
 * product that has ever sold simply fails.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role } = await resolveActorRole(req)
  if (!roleAtLeast(role, "admin")) {
    res.status(403).json({ message: "Only an admin can delete products." })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "title"],
    filters: { id: req.params.id },
  })
  if (!products[0]) {
    res.status(404).json({ message: "That product no longer exists." })
    return
  }

  await clearReservations(req, req.params.id)

  await deleteProductsWorkflow(req.scope).run({
    input: { ids: [req.params.id] },
  })

  res.json({ id: req.params.id, deleted: true })
}

/** Drop reservations held against this product's inventory items, so the
 *  delete below isn't refused. See the route comment for why this is safe. */
async function clearReservations(
  req: AuthenticatedMedusaRequest,
  productId: string
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const inventoryService = req.scope.resolve(Modules.INVENTORY)

  const { data: variants } = await query.graph({
    entity: "product_variant",
    fields: ["id", "sku"],
    filters: { product_id: productId },
  })
  const skus = variants.map((v) => v.sku).filter((s): s is string => !!s)
  if (!skus.length) return

  const { data: items } = await query.graph({
    entity: "inventory_item",
    fields: ["id", "sku"],
    filters: { sku: skus },
  })
  if (!items.length) return

  const { data: reservations } = await query.graph({
    entity: "reservation",
    fields: ["id"],
    filters: { inventory_item_id: items.map((i) => i.id) },
  })
  if (!reservations.length) return

  await inventoryService.deleteReservationItems(reservations.map((r) => r.id))
}
