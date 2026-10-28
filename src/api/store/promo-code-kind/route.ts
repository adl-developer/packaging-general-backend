import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { promoCodeKind } from "../../../utils/promo-code-kind"

/**
 * GET /store/promo-code-kind?code=X
 *
 * Public, read-only: `{ kind: "free_delivery" | "discount" | null }` for an
 * ACTIVE code-triggered promotion (see `utils/promo-code-kind.ts`). The
 * storefront asks only after Medusa accepted a code but then dropped it from
 * the cart, so a free-delivery code on a cart with nothing to discount gets
 * a reason instead of "Invalid discount code".
 *
 * Reveals nothing Medusa doesn't already: an unknown code 400s on
 * `POST /store/carts/:id` ("The promotion code X is invalid"). Rate-limited in
 * `api/middlewares.ts` like the other public lookups.
 */
const MAX_CODE_LENGTH = 64

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const raw = req.query.code
  const code = typeof raw === "string" ? raw.trim() : ""
  if (!code || code.length > MAX_CODE_LENGTH) {
    return res.json({ kind: null })
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "promotion",
    fields: ["code", "status", "is_automatic", "application_method.target_type"],
    filters: { code },
  })

  return res.json({ kind: promoCodeKind(data[0] as Parameters<typeof promoCodeKind>[0]) })
}
