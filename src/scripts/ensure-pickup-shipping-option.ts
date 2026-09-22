import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createShippingOptionsWorkflow } from "@medusajs/medusa/core-flows"
import { PICKUP_TYPE_CODE } from "../utils/pickup"
import { listPickupOptionIds, loadPickupPoint } from "../utils/pickup-options"

/**
 * Make sure the free "Store Pickup" shipping option exists — the one checkout
 * attaches when a customer chooses to collect their order (customer
 * self-pickup, 2026-09-22).
 *
 *   npx medusa exec ./src/scripts/ensure-pickup-shipping-option.ts
 *
 * Idempotent: if ANY shipping option already has type code `pickup` (the
 * shape `seed-ghana.ts` creates on fresh stores), nothing is created. Nothing
 * else in the store is touched.
 *
 * Production was seeded with "Standard Delivery" instead of Store Pickup, so
 * this is the go-live step for pickup, run once on Render AFTER the backend
 * that understands pickup has deployed (an older backend would treat this
 * GH₵0 flat option as the delivery fallback — see utils/pickup.ts).
 *
 * Pickup is only OFFERED at checkout once Settings → Business Location has an
 * address and a phone (pickup phone, or the courier phone as a fallback) —
 * the script reports whether that is already the case.
 *
 * The option uses the manual fulfillment provider, which must be LINKED to the
 * zone's stock location (Medusa validates it — see the Yango ensure script's
 * header for the error this avoids); the link is created when missing.
 */
const MANUAL_PROVIDER_ID = "manual_manual"
const CURRENCY = "ghs"

export default async function ensurePickupShippingOption({
  container,
}: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const existing = await listPickupOptionIds(query)
  if (existing.size) {
    logger.info(
      `Pickup option already exists (${[...existing].join(", ")}) — nothing created.`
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

    const { data: locations } = await query.graph({
      entity: "stock_location",
      fields: ["id", "name", "fulfillment_sets.id", "fulfillment_providers.id"],
    })
    const link = container.resolve(ContainerRegistrationKeys.LINK)
    for (const loc of locations) {
      const servesSet = (loc.fulfillment_sets ?? []).some(
        (fs) => fs?.id === set.id
      )
      const linked = (loc.fulfillment_providers ?? []).some(
        (fp) => fp?.id === MANUAL_PROVIDER_ID
      )
      if (!servesSet || linked) continue
      await link.create({
        [Modules.STOCK_LOCATION]: { stock_location_id: loc.id },
        [Modules.FULFILLMENT]: { fulfillment_provider_id: MANUAL_PROVIDER_ID },
      })
      logger.info(
        `Linked ${MANUAL_PROVIDER_ID} to stock location "${loc.name ?? loc.id}".`
      )
    }

    const [{ data: profiles }, { data: regions }] = await Promise.all([
      query.graph({ entity: "shipping_profile", fields: ["id", "name", "type"] }),
      query.graph({ entity: "region", fields: ["id", "name", "currency_code"] }),
    ])
    const profile = profiles.find((p) => p.type === "default") ?? profiles[0]
    if (!profile) {
      logger.error(
        "No shipping profile found — run the Ghana seed first. Nothing created."
      )
      return
    }
    const ghRegions = regions.filter(
      (r) => (r.currency_code ?? "").toLowerCase() === CURRENCY
    )

    await createShippingOptionsWorkflow(container).run({
      input: [
        {
          name: "Store Pickup",
          price_type: "flat",
          provider_id: MANUAL_PROVIDER_ID,
          service_zone_id: zone.id,
          shipping_profile_id: profile.id,
          type: {
            label: "Pickup",
            description: "Collect from our Accra warehouse.",
            code: PICKUP_TYPE_CODE,
          },
          prices: [
            { currency_code: CURRENCY, amount: 0 },
            ...ghRegions.map((r) => ({ region_id: r.id, amount: 0 })),
          ],
          rules: [
            { attribute: "enabled_in_store", value: "true", operator: "eq" },
            { attribute: "is_return", value: "false", operator: "eq" },
          ],
        },
      ],
    })
    logger.info(
      `Created free "Store Pickup" option on zone "${zone.name ?? zone.id}" (set "${set.name}", profile "${profile.name ?? profile.id}").`
    )
  }

  const point = await loadPickupPoint(query)
  if (!point) {
    logger.warn(
      "Pickup is NOT offered at checkout yet: save an address in Settings → Business Location."
    )
  } else if (!point.phone) {
    logger.warn(
      "Pickup is NOT offered at checkout yet: add a pickup phone (or the courier phone) in Settings → Business Location."
    )
  } else {
    logger.info(
      `Pickup is offered at checkout: ${point.address}, ${point.city} · call ${point.phone}.`
    )
  }
}
