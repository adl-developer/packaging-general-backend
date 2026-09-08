import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createShippingOptionsWorkflow } from "@medusajs/medusa/core-flows"
import {
  syncYangoShippingOptionData,
  YANGO_PROVIDER_ID,
} from "../utils/yango-option-sync"

/**
 * Make sure the calculated "Yango Delivery" shipping option exists, then
 * copy the Delivery-quote settings + Business Location onto its data.
 *
 *   npx medusa exec ./src/scripts/ensure-yango-shipping-option.ts
 *
 * Idempotent: an existing Yango option is left as it is (only its data is
 * re-synced); nothing else in the store is touched — Standard Delivery stays
 * in place as the manual option.
 *
 * ⚠ Medusa refuses a shipping option whose provider is not LINKED to the
 * zone's stock location ("Providers (yango_yango) are not enabled for the
 * service location" — hit on Render 2026-09-08: the Accra location was
 * seeded with manual_manual only). So the script links yango_yango to every
 * stock location behind the zone's fulfillment set first, when missing.
 *
 * Production was seeded without the Yango option (`seed-ghana.ts` defines the same shape for fresh stores), so this
 * is the go-live step for live checkout quotes, run once on Render after the
 * backend that reads `pg_quote` has deployed.
 *
 * Checkout prefers the calculated option once it has a price (see
 * storefront `lib/shipping-option.ts`), and the provider prices every cart —
 * with Yango's quote + markup, or the configured fallback fee — so adding
 * this option never leaves a cart without a delivery price.
 */
export default async function ensureYangoShippingOption({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const { data: existing } = await query.graph({
    entity: "shipping_option",
    fields: ["id", "name"],
    filters: { provider_id: YANGO_PROVIDER_ID },
  })

  if (existing.length) {
    logger.info(
      `Yango option already exists: ${existing.map((o) => `${o.name} (${o.id})`).join(", ")} — re-syncing data only.`
    )
  } else {
    const { data: sets } = await query.graph({
      entity: "fulfillment_set",
      fields: ["id", "name", "service_zones.id", "service_zones.name"],
    })
    const set =
      sets.find((s) => s.name === "Ghana Delivery") ??
      sets.find((s) => (s.service_zones ?? []).length > 0)
    const zone = set?.service_zones?.[0]
    if (!set || !zone) {
      logger.error(
        "No fulfillment set with a service zone found — run the Ghana seed (or create the zone in Medusa admin) first. Nothing created."
      )
      return
    }
    // Link the provider to the location(s) behind this fulfillment set —
    // the precondition Medusa validates when the option is created.
    const { data: locations } = await query.graph({
      entity: "stock_location",
      fields: ["id", "name", "fulfillment_sets.id", "fulfillment_providers.id"],
    })
    const link = container.resolve(ContainerRegistrationKeys.LINK)
    for (const loc of locations) {
      const servesSet = (loc.fulfillment_sets ?? []).some((fs) => fs?.id === set.id)
      const linked = (loc.fulfillment_providers ?? []).some((fp) => fp?.id === YANGO_PROVIDER_ID)
      if (!servesSet || linked) continue
      await link.create({
        [Modules.STOCK_LOCATION]: { stock_location_id: loc.id },
        [Modules.FULFILLMENT]: { fulfillment_provider_id: YANGO_PROVIDER_ID },
      })
      logger.info(`Linked ${YANGO_PROVIDER_ID} to stock location "${loc.name ?? loc.id}".`)
    }

    const { data: profiles } = await query.graph({
      entity: "shipping_profile",
      fields: ["id", "name", "type"],
    })
    const profile = profiles.find((p) => p.type === "default") ?? profiles[0]
    if (!profile) {
      logger.error("No shipping profile found — run the Ghana seed first. Nothing created.")
      return
    }

    await createShippingOptionsWorkflow(container).run({
      input: [
        {
          name: "Yango Delivery",
          price_type: "calculated",
          provider_id: YANGO_PROVIDER_ID,
          service_zone_id: zone.id,
          shipping_profile_id: profile.id,
          type: {
            label: "Scheduled",
            description: "Delivered by Yango within 2–3 business days.",
            code: "yango-scheduled",
          },
          data: { id: "yango-scheduled", service_code: "scheduled" },
          rules: [
            { attribute: "enabled_in_store", value: "true", operator: "eq" },
            { attribute: "is_return", value: "false", operator: "eq" },
          ],
        },
      ],
    })
    logger.info(
      `Created calculated "Yango Delivery" option on zone "${zone.name ?? zone.id}" (set "${set.name}", profile "${profile.name ?? profile.id}").`
    )
  }

  const { synced } = await syncYangoShippingOptionData(container)
  logger.info(
    synced
      ? `Synced Delivery-quote settings + Business Location onto ${synced} option(s). Checkout now quotes via Yango.`
      : "Nothing to sync."
  )
}
