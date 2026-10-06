import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

/**
 * GET /store/carts/:id/order → `{ order_id: string | null }`
 *
 * Which order (if any) a cart became. Exists for the storefront's Paystack
 * callback: the Paystack WEBHOOK also completes the cart, and when it gets
 * there first the browser's own `cart.complete()` fails (400 "Payment
 * collection has not been initiated", or 404 "Cart not found" while the
 * webhook's completion is still running). Seen twice on 2026-10-06. Without
 * this lookup the storefront showed the "payment received, order needs
 * confirmation" screen for an order that had in fact been placed.
 *
 * Reads Medusa's own `order_cart` link, the same one `completeCartWorkflow`
 * checks for idempotency. Holding a cart id already means holding that
 * checkout session, and the order id it returns is what the confirmation page
 * is given anyway, so this exposes nothing new.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "order_cart",
    fields: ["order_id"],
    filters: { cart_id: req.params.id },
  })
  const orderId = (data?.[0] as { order_id?: string } | undefined)?.order_id
  return res.json({ order_id: orderId ?? null })
}
