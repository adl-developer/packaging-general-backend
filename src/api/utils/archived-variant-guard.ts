import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ARCHIVED_VARIANT_MESSAGE, isArchived } from "../../utils/archive"

/**
 * Refuse adding an ARCHIVED VARIANT to a cart (2026-10-05).
 *
 * An archived PRODUCT needs no guard: archiving sets it to draft, and Medusa
 * itself refuses variants of unpublished products. A single archived variant
 * of a product that stays on sale has no status of its own, so without this
 * a stale tab, a reorder or a direct API call could still add it. The
 * storefront hides archived variants; this is the server-side boundary.
 *
 * Covers Medusa's `POST /store/carts/:id/line-items` (`variant_id`) and
 * `POST /store/carts` (`items[].variant_id`). Fails OPEN on a lookup error:
 * a broken guard must not stop every customer adding anything to a cart.
 */

/** Variant ids an add-to-cart / create-cart body asks for. */
export function variantIdsIn(body: unknown): string[] {
  const b = (body ?? {}) as { variant_id?: unknown; items?: unknown }
  const ids: string[] = []
  if (typeof b.variant_id === "string" && b.variant_id) ids.push(b.variant_id)
  if (Array.isArray(b.items)) {
    for (const item of b.items) {
      const id = (item as { variant_id?: unknown } | null)?.variant_id
      if (typeof id === "string" && id) ids.push(id)
    }
  }
  return [...new Set(ids)]
}

export async function rejectArchivedVariants(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const ids = variantIdsIn(req.body)
  if (!ids.length) return next()

  try {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "product_variant",
      fields: ["id", "metadata"],
      filters: { id: ids },
    })
    if (data.some((v) => isArchived(v.metadata as Record<string, unknown> | null))) {
      res.status(400).json({ type: "not_allowed", message: ARCHIVED_VARIANT_MESSAGE })
      return
    }
  } catch {
    // Fail open — see the header.
  }
  next()
}

export const archivedVariantGuardMiddlewares = [
  {
    matcher: "/store/carts/:id/line-items",
    method: "POST" as const,
    middlewares: [rejectArchivedVariants],
  },
  {
    matcher: "/store/carts",
    method: "POST" as const,
    middlewares: [rejectArchivedVariants],
  },
]
