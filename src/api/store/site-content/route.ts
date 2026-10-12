import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  readBusinessHours,
  readLegalDoc,
} from "../../admin/pg/settings/site-content"
import { readAbout } from "../../admin/pg/settings/about"
import { readDeliveryArea } from "../../admin/pg/settings/delivery-area"
import { readFulfillmentMethods } from "../../admin/pg/settings/fulfillment-methods"
import { readDeliveryQuote } from "../../admin/pg/settings/delivery-quote"
import { getConfiguredLevies } from "../../../utils/levy-config"

/**
 * GET /store/site-content
 *
 * Public, read-only. Serves the admin-editable site content out of store
 * metadata: the Terms & Conditions and Privacy Policy documents, and the
 * store's business hours.
 *
 * ⚠ `customized: false` on a legal document means "no admin has saved one" —
 * the storefront must keep rendering its own built-in /terms or /privacy page,
 * NOT the body returned here (which is only the editor's prefill text).
 *
 * ⚠ `business_hours.configured: false` means the storefront must show no
 * outside-hours notice at all — hours nobody set are not hours to warn about.
 *
 * Same 60s cache as /store/active-promotion: an admin edit can take up to a
 * minute to show on the storefront; that is not a failed save.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const [{ data: stores }, levies] = await Promise.all([
    query.graph({ entity: "store", fields: ["id", "metadata"] }),
    getConfiguredLevies(query as any),
  ])
  const metadata =
    (stores[0]?.metadata as Record<string, unknown> | null) ?? null

  res.setHeader("Cache-Control", "public, max-age=60")
  return res.json({
    terms: readLegalDoc(metadata, "terms"),
    privacy: readLegalDoc(metadata, "privacy"),
    business_hours: readBusinessHours(metadata),
    // The about defaults ARE the live page (no dual-render rule like the
    // legal documents) — the storefront renders whatever comes back here.
    about: readAbout(metadata),
    // The configured VAT/NHIL/GETFund split (percentage points), so the cart
    // and checkout itemise each levy the same way the order documents do.
    // Rides here because a Settings → Platform save already refreshes the
    // storefront's site-content cache (client, 2026-09-23).
    levies,
    // Greater Accra only switch, so the delivery form can warn the moment a
    // pin lands outside. Advisory: the delivery route enforces it regardless.
    delivery_area: readDeliveryArea(metadata),
    // Settings → Platform → Delivery quotes → "Live quotes": the storefront
    // shows "Powered by Yango Delivery" only while it is on (user, 2026-09-29).
    yango_delivery: { live_quotes: readDeliveryQuote(metadata).enabled },
    // Settings → Platform pickup / delivery switches (2026-10-12): the delivery
    // step greys out a switched-off method, or pauses checkout when both are
    // off. Advisory: the delivery route enforces it regardless.
    fulfillment_methods: readFulfillmentMethods(metadata),
  })
}
