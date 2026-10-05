import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { buildArchiveList, type RawArchiveProduct } from "./archive-list"

/**
 * `GET /admin/pg/archive` — everything archived, for the portal's Archived
 * subtab. Lives at `/admin/pg/archive` rather than `/admin/pg/products/
 * archived` so it can never be shadowed by the `products/[id]` route.
 *
 * The archive flag is in metadata, which `query.graph` can't filter on
 * reliably, so the (small) catalogue is read and filtered in `buildArchiveList`.
 */
export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: [
      "id",
      "title",
      "thumbnail",
      "metadata",
      "variants.id",
      "variants.sku",
      "variants.title",
      "variants.metadata",
      "variants.options.value",
      "variants.options.option.title",
    ],
  })
  res.json(buildArchiveList(data as RawArchiveProduct[]))
}
