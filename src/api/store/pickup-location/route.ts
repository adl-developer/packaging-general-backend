import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { isPickupAvailable } from "../../../utils/pickup"
import {
  listPickupOptionIds,
  loadPickupPoint,
} from "../../../utils/pickup-options"

/**
 * GET /store/pickup-location — customer self-pickup (2026-09-22).
 *
 * Public, read-only. Tells the checkout delivery step whether to offer the
 * "Pick up from our warehouse" card, and what to show on it: the Business
 * Location address + map pin, the customer-facing pickup phone and any
 * pickup instructions (all edited in admin Settings → Business Location).
 *
 * `available: false` → the storefront shows delivery only. That happens when
 * there is no Business Location, no phone to call, or no pickup shipping
 * option on the store (run scripts/ensure-pickup-shipping-option.ts).
 * `POST /store/carts/:id/delivery` applies the same rule, so a stale page can
 * never attach pickup the store can't honour.
 *
 * Same 60s cache as /store/site-content: a settings save can take up to a
 * minute to show at checkout.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const [point, pickupIds] = await Promise.all([
    loadPickupPoint(query),
    listPickupOptionIds(query),
  ])
  const available = isPickupAvailable(point, pickupIds.size > 0)

  res.setHeader("Cache-Control", "public, max-age=60")
  return res.json({
    available,
    location: available ? point : null,
  })
}
