import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { refetchCart } from "@medusajs/medusa/api/store/carts/helpers"
import {
  syncMoqTiersForCart,
  syncPlatformFeeForCart,
} from "../../../../../utils/cart-charges"
import { refreshCartIfChanged } from "../../../../../utils/cart-changes"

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

  // 2026-10-02: Medusa keeps a cart line's ADD-TIME price, so a product whose
  // price (or weight) an admin changed is brought up to date here, BEFORE the
  // tiers and fee, so the Paystack amount fixed after this read is current.
  // `items_changed` lets the storefront tell the customer. A failed check must
  // not cost the fee sync below (that is the money guarantee): log and go on.
  let itemsChanged = false
  try {
    itemsChanged = (await refreshCartIfChanged(req.scope, cartId))?.changed ?? false
  } catch (err) {
    console.error(`[cart-sync] change check failed for ${cartId}:`, err)
  }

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
      changed: itemsChanged || moqTiers.changed || platformFee.changed,
      items_changed: itemsChanged,
      moq_tiers: moqTiers,
      platform_fee: platformFee,
    },
  })
}
