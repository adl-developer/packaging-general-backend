import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";

/**
 * GET /store/active-promotion
 *
 * Public, read-only. Returns the current code-triggered active promotion (or
 * null) so the storefront promo bar / cart promo box / discount hints render
 * from live data instead of a hard-coded code. Automatic promotions are
 * excluded — they apply without a code, so there's nothing to advertise.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);

  const { data: promotions } = await query.graph({
    entity: "promotion",
    fields: [
      "code",
      "is_automatic",
      "status",
      "application_method.type",
      "application_method.value",
      "application_method.target_type",
      "campaign.name",
    ],
    filters: { status: "active" },
  });

  const promo = promotions.find((p) => !!p.code && !p.is_automatic);

  // Promotions change rarely — let proxies/browsers cache for a minute.
  res.setHeader("Cache-Control", "public, max-age=60");
  return res.json({
    promotion: promo
      ? {
          code: promo.code,
          value: Number(promo.application_method?.value ?? 0),
          value_type: promo.application_method?.type ?? "percentage",
          target_type: promo.application_method?.target_type ?? "order",
          // Campaign name (e.g. "Easter") lets the storefront render
          // promo-specific copy ("…for all Easter orders") instead of generic.
          campaign_name: promo.campaign?.name ?? null,
        }
      : null,
  });
}
