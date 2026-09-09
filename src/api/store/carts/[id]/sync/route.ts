import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { refetchCart } from "@medusajs/medusa/api/store/carts/helpers"
import {
  syncMoqTiersForCart,
  syncPlatformFeeForCart,
} from "../../../../../utils/cart-charges"

/**
 * POST /store/carts/:id/sync?fields=… — both server-computed charges in one
 * request, in the order that matters (MOQ tiers, then the platform fee), then
 * the cart read back with the caller's `fields`.
 *
 * Replaces the storefront's retrieve → POST moq-tiers → POST platform-fee →
 * conditional re-read sequence (three or four round trips on every money-
 * relevant read) with one. The two single-purpose routes stay for deploy skew.
 * `fields` is parsed by Medusa's own store-cart query config (see
 * `src/api/middlewares.ts`), so the `*relation` / `+field` syntax and the
 * default field set are exactly those of `GET /store/carts/:id`.
 *
 * ⚠⚠ The money guarantee is the CALL SITE: the storefront calls this inside
 * the `getCart()` that `initiatePaystack` runs right before
 * `initiatePaymentSession` fixes the Paystack amount. See `utils/cart-charges`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const cartId = req.params.id

  const moqTiers = await syncMoqTiersForCart(req.scope, cartId)
  if (!moqTiers) {
    return res.status(404).json({ message: "Cart not found." })
  }
  const platformFee = await syncPlatformFeeForCart(req.scope, cartId)
  if (!platformFee) {
    return res.status(404).json({ message: "Cart not found." })
  }

  const cart = await refetchCart(cartId, req.scope, req.queryConfig.fields)

  return res.json({
    cart,
    sync: {
      changed: moqTiers.changed || platformFee.changed,
      moq_tiers: moqTiers,
      platform_fee: platformFee,
    },
  })
}
