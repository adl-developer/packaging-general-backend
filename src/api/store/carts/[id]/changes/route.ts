import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { refreshCartIfChanged } from "../../../../../utils/cart-changes"

/**
 * POST /store/carts/:id/changes — has a product in this cart changed price or
 * weight since the customer added it? If so the cart is brought up to date
 * and `changed: true` tells the cart page to show "One or more products in
 * your cart has changed." (client, 2026-10-02). Logic and the reason it
 * exists (Medusa keeps a line's add-time price): `utils/cart-changes.ts`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const result = await refreshCartIfChanged(req.scope, req.params.id)
  if (!result) {
    return res.status(404).json({ message: "Cart not found." })
  }
  return res.json(result)
}
