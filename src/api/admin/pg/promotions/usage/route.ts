import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { countOrdersByPromotion, type OrderWithPromotions } from "./count"

/** Orders scanned. The store is small; `sampled` says so if it ever isn't. */
const ORDER_SCAN_CAP = 5000

/**
 * GET /admin/pg/promotions/usage → `{ usage: { [promotionId]: orders },
 * sampled }`, the Promo Codes screen's Usage column. See ./count.ts for why
 * Medusa's own `promotion.used` can't be used for codes without a limit.
 */
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data, metadata } = await query.graph({
    entity: "order",
    fields: ["id", "status", "promotions.id"],
    filters: { is_draft_order: false },
    pagination: { skip: 0, take: ORDER_SCAN_CAP, order: { created_at: "DESC" } },
  })
  res.json({
    usage: countOrdersByPromotion(data as unknown as OrderWithPromotions[]),
    sampled: (metadata?.count ?? data.length) > ORDER_SCAN_CAP,
  })
}
