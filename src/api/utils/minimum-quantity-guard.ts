import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

/**
 * No payment for a cart that holds a product below its minimum order
 * quantity (client report 2026-11-13: an order went through with 5 + 5 of two
 * box types whose minimum is 10 each).
 *
 * The product page always enforced `product.metadata.moq`, but the cart
 * page's quantity stepper went down to 1 and nothing on the server checked.
 * The storefront now enforces it on the cart and payment pages; this is the
 * server-side boundary, at the last point before money moves: starting a
 * payment session.
 *
 * The rule is PER CART LINE (one product variant = one box type), matching
 * the product page, which refuses to add fewer than the minimum of a variant.
 * Service lines (printing setup, `metadata.service`) and the platform-fee
 * line carry no minimum.
 *
 * Deliberately NOT at cart completion, same reason as orders-paused-guard:
 * by then the customer may already have paid. Fails OPEN on a lookup error so
 * a broken guard cannot stop every checkout.
 */

export const BELOW_MINIMUM_CODE = "below_minimum_quantity"

/** A product's minimum order quantity; anything missing or invalid is 1. */
export function productMoq(metadata: Record<string, unknown> | null | undefined): number {
  const n = Number(metadata?.moq)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1
}

type GuardLine = {
  quantity?: unknown
  product_title?: string | null
  title?: string | null
  metadata?: Record<string, unknown> | null
  product?: { metadata?: Record<string, unknown> | null } | null
}

export type BelowMinimum = { name: string; moq: number; quantity: number }

/** Every goods line whose quantity is under its product's minimum. */
export function linesBelowMinimum(lines: GuardLine[]): BelowMinimum[] {
  const out: BelowMinimum[] = []
  for (const line of lines) {
    if (!line || line.metadata?.pg_platform_fee) continue
    const meta = line.product?.metadata ?? null
    if (meta?.service) continue
    const moq = productMoq(meta)
    const quantity = Number(line.quantity ?? 0)
    if (moq > 1 && quantity < moq) {
      out.push({ name: line.product_title || line.title || "An item", moq, quantity })
    }
  }
  return out
}

export function belowMinimumMessage(lines: BelowMinimum[]): string {
  const parts = lines.map((l) => `${l.name} (minimum ${l.moq} units)`)
  return `Some items are below their minimum order quantity: ${parts.join(", ")}. Please update your cart.`
}

export async function rejectPaymentBelowMinimum(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  try {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "payment_collection",
      fields: [
        "id",
        "cart.items.quantity",
        "cart.items.product_title",
        "cart.items.title",
        "cart.items.metadata",
        "cart.items.product.metadata",
      ],
      filters: { id: req.params.id },
    })
    const items =
      (data[0] as { cart?: { items?: GuardLine[] | null } | null } | undefined)?.cart?.items ?? []
    const below = linesBelowMinimum(items)
    if (below.length) {
      res.status(409).json({
        type: "not_allowed",
        code: BELOW_MINIMUM_CODE,
        message: belowMinimumMessage(below),
      })
      return
    }
  } catch {
    // Fail open — see the header.
  }
  next()
}

export const minimumQuantityGuardMiddlewares = [
  {
    matcher: "/store/payment-collections/:id/payment-sessions",
    method: "POST" as const,
    middlewares: [rejectPaymentBelowMinimum],
  },
]
