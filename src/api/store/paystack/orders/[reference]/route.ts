import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

/**
 * GET /store/paystack/orders/:reference → `{ order_id: string | null }`
 *
 * Which order (if any) a Paystack payment became. Used by the storefront's
 * `/checkout/callback` before it falls back to the "payment received, your
 * order needs confirmation" screen.
 *
 * Why by REFERENCE and not by the browser's cart: on 2026-10-06 two
 * production checkouts came back to a different storefront host (Paystack's
 * callback URL pointed at staging), whose cart cookie held a stale cart. The
 * webhook had already placed the orders from the paid carts, but the callback
 * only knew the stale one. The reference is in the callback URL itself, so it
 * always names the cart that was actually paid.
 *
 * Path: payment_session.data.paystackTxRef → its payment collection → the
 * cart (cart_payment_collection link) → the order (order_cart link, the one
 * completeCartWorkflow writes). The order id is what the confirmation page is
 * given anyway; the rate limit (api/middlewares.ts) stops reference guessing.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const reference = String(req.params.reference ?? "").trim()
  if (!reference || reference.length > 200) {
    return res.json({ order_id: null })
  }

  const pg = req.scope.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  const row = await pg
    .select("oc.order_id")
    .from({ ps: "payment_session" })
    .join(
      { cpc: "cart_payment_collection" },
      "cpc.payment_collection_id",
      "ps.payment_collection_id",
    )
    .join({ oc: "order_cart" }, "oc.cart_id", "cpc.cart_id")
    .whereRaw("ps.data->>'paystackTxRef' = ?", [reference])
    .whereNull("ps.deleted_at")
    .whereNull("cpc.deleted_at")
    .whereNull("oc.deleted_at")
    .first()

  return res.json({ order_id: (row as { order_id?: string } | undefined)?.order_id ?? null })
}
