import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";

/**
 * GET /store/active-promotion
 *
 * Public, read-only. Returns the current code-triggered active promotion (or
 * null) so the storefront promo bar / cart promo box / discount hints render
 * from live data instead of a hard-coded code. Automatic promotions are
 * excluded — they apply without a code, so there's nothing to advertise.
 *
 * ALSO returns the announcement-bar override the admin portal writes
 * (Promotions → Promotional Banner). It rides along here rather than on a
 * route of its own because the promo bar renders on every page and already
 * makes this call — a second fetch would double the header's cost to carry
 * two short strings.
 *
 * ⚠ The banner lives in **store metadata**, not a table of its own. Medusa has
 * no settings module and this is two fields. ⚠ Medusa's own
 * `POST /admin/stores/:id` REPLACES metadata; `api/utils/merge-store-metadata.ts`
 * turns it into a merge so writing these keys leaves everything else intact.
 * Storing it here is also what keeps the admin free of a migration.
 */

/** Keys under `store.metadata`. Shared verbatim with the admin portal's
 *  `lib/data/banner.ts` — change both together or the banner silently stops
 *  round-tripping. */
const BANNER_LIVE_KEY = "promo_banner_live";
const BANNER_MESSAGE_KEY = "promo_banner_message";

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);

  const [{ data: promotions }, { data: stores }] = await Promise.all([
    query.graph({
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
    }),
    query.graph({ entity: "store", fields: ["id", "metadata"] }),
  ]);

  const promo = promotions.find((p) => !!p.code && !p.is_automatic);

  const metadata = (stores[0]?.metadata ?? {}) as Record<string, unknown>;
  const rawMessage = metadata[BANNER_MESSAGE_KEY];
  const message = typeof rawMessage === "string" ? rawMessage.trim() : "";
  // Absent means "never configured", which must behave exactly as it did
  // before this field existed — the bar shows whenever a promotion is active.
  // Only an explicit `false` pauses it.
  const live = metadata[BANNER_LIVE_KEY] !== false;

  // Promotions change rarely — let proxies/browsers cache for a minute.
  // ⚠ This is why a banner edit in admin can take up to 60s to show up on the
  // storefront; it is not a failed save.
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
    banner: { live, message },
  });
}
