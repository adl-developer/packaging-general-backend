import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { CHECKOUT_PAUSED_MESSAGE } from "../admin/pg/settings/fulfillment-methods"
import { readOrderAcceptance } from "../admin/pg/settings/order-acceptance"

/**
 * No new payments while orders are paused (Settings → Order Acceptance,
 * 2026-10-16).
 *
 * The delivery route already refuses a paused checkout (`checkout_paused`),
 * but a cart that chose its delivery BEFORE the pause still has a shipping
 * method, and could go straight to Paystack. This closes that door at the
 * last point before money moves: starting a payment session.
 *
 * Deliberately NOT at cart completion: by then the customer may already have
 * paid on Paystack's page, and refusing would leave a paid checkout with no
 * order. Fails OPEN on a lookup error for the same reason the other store
 * guards do — a broken guard must not stop every checkout.
 */
export async function rejectPaymentWhileOrdersPaused(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  try {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({ entity: "store", fields: ["id", "metadata"] })
    const metadata = (data[0]?.metadata as Record<string, unknown> | null) ?? null
    if (!readOrderAcceptance(metadata).open) {
      res.status(409).json({
        type: "not_allowed",
        code: "checkout_paused",
        message: CHECKOUT_PAUSED_MESSAGE,
      })
      return
    }
  } catch {
    // Fail open — see the header.
  }
  next()
}

export const ordersPausedGuardMiddlewares = [
  {
    matcher: "/store/payment-collections/:id/payment-sessions",
    method: "POST" as const,
    middlewares: [rejectPaymentWhileOrdersPaused],
  },
]
