import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { syncPlatformFeeForCart } from "../../../../../utils/cart-charges"

/**
 * POST /store/carts/:id/platform-fee — bring the cart's platform-fee line into
 * agreement with the configured fee. Idempotent; `changed` tells the caller
 * whether the line moved.
 *
 * Since 2026-09-09 the logic lives in `utils/cart-charges.ts` and the
 * storefront calls `POST /store/carts/:id/sync` (tiers + fee + cart read in
 * one request). This route stays so a storefront deployed before that switch
 * keeps working — the two must never diverge, which is why it is a one-liner.
 *
 * ⚠⚠ The money guarantee is the CALL SITE (immediately before
 * `initiatePaymentSession`), not this route — see `utils/cart-charges.ts`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const platformFee = await syncPlatformFeeForCart(req.scope, req.params.id)
  if (!platformFee) {
    return res.status(404).json({ message: "Cart not found." })
  }
  return res.json({ platform_fee: platformFee })
}
