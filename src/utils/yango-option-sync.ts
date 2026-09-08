import type { IFulfillmentModuleService, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  readBusinessLocation,
  type BusinessLocation,
} from "../api/admin/pg/settings/business-location"
import {
  readDeliveryQuote,
  type DeliveryQuoteConfig,
} from "../api/admin/pg/settings/delivery-quote"

/**
 * Copy the checkout-quote configuration onto the Yango shipping option.
 *
 * The fulfillment provider that prices "Yango Delivery" at checkout cannot
 * query the store (module isolation), but Medusa hands it the shipping
 * option's `data` on every quote — list, calculate, attach and the re-price
 * on every cart change alike. So `store.metadata` stays the single place
 * Settings writes (`delivery_quote` + `business_location`), and this helper
 * derives the option's `data.pg_quote` from it after each of those saves.
 *
 * Idempotent; a store with no Yango option (production before
 * `scripts/ensure-yango-shipping-option.ts` has run) is a no-op. Callers
 * must not let a sync failure fail the settings save — the metadata is
 * already written and the next save re-syncs.
 *
 * ⚠ Written through the fulfillment MODULE, not `updateShippingOptionsWorkflow`:
 * the workflow's upsert step derives "relations to load" from every nested
 * object in the update (only `metadata` is exempt), so `data.pg_quote.warehouse`
 * became a populate path and MikroORM crashed with "Cannot read properties
 * of undefined (reading 'properties')" — hit on Render 2026-09-08. The module
 * service lists with fixed relations and assigns the JSON column directly.
 */

export const YANGO_PROVIDER_ID = "yango_yango"

export function buildYangoOptionData(
  existing: Record<string, unknown> | null | undefined,
  config: DeliveryQuoteConfig,
  location: BusinessLocation | null,
  now: Date = new Date()
): Record<string, unknown> {
  return {
    ...(existing ?? {}),
    id: "yango-scheduled",
    service_code: "scheduled",
    pg_quote: {
      ...config,
      warehouse: location
        ? {
            lat: location.lat,
            lng: location.lng,
            address: location.address,
            city: location.city,
            phone: location.phone ?? null,
          }
        : null,
      synced_at: now.toISOString(),
    },
  }
}

export async function syncYangoShippingOptionData(
  container: MedusaContainer
): Promise<{ synced: number }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const [{ data: stores }, { data: options }] = await Promise.all([
    query.graph({ entity: "store", fields: ["id", "metadata"] }),
    query.graph({
      entity: "shipping_option",
      fields: ["id", "data"],
      filters: { provider_id: YANGO_PROVIDER_ID },
    }),
  ])
  if (!options.length) return { synced: 0 }

  const metadata = (stores[0]?.metadata as Record<string, unknown> | null) ?? null
  const config = readDeliveryQuote(metadata)
  const { location } = readBusinessLocation(metadata)
  const now = new Date()

  const fulfillment = container.resolve<IFulfillmentModuleService>(Modules.FULFILLMENT)
  for (const o of options as { id: string; data?: Record<string, unknown> | null }[]) {
    await fulfillment.updateShippingOptions(o.id, {
      data: buildYangoOptionData(o.data, config, location, now),
    })
  }
  container
    .resolve(ContainerRegistrationKeys.LOGGER)
    .info?.(
      `[yango] synced quote config onto ${options.length} shipping option(s): quotes ${
        config.enabled ? "on" : "OFF"
      }, markup ${config.markup_percent}%, fallback GHS ${config.fallback_fee}, warehouse ${
        location ? "set" : "MISSING"
      }`
    )
  return { synced: options.length }
}

/** Fire-and-forget form for the settings routes: logs, never throws. */
export async function syncYangoShippingOptionDataSafely(container: MedusaContainer): Promise<void> {
  try {
    await syncYangoShippingOptionData(container)
  } catch (err) {
    container
      .resolve(ContainerRegistrationKeys.LOGGER)
      .error?.(`[yango] option data sync failed (settings are saved; next save re-syncs): ${(err as Error).message}`)
  }
}
