import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { syncMoqTiersForCart } from "../../../../../utils/cart-charges"

/**
 * POST /store/carts/:id/moq-tiers — bring each goods line's unit price into
 * agreement with its product's MOQ tiers (`metadata.tiers`). Idempotent;
 * `changed` tells the caller whether a line moved.
 *
 * Since 2026-09-09 the logic lives in `utils/cart-charges.ts` and the
 * storefront calls `POST /store/carts/:id/sync`, which runs this BEFORE the
 * platform fee (the fee's base is the tier-adjusted `unit_price × quantity`).
 * This route stays for deploy skew and must not diverge from the helper.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const moqTiers = await syncMoqTiersForCart(req.scope, req.params.id)
  if (!moqTiers) {
    return res.status(404).json({ message: "Cart not found." })
  }
  return res.json({ moq_tiers: moqTiers })
}
