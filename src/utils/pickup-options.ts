import { readBusinessLocation } from "../api/admin/pg/settings/business-location"
import {
  fulfillmentMethodOf,
  isPickupOption,
  pickupPointFrom,
  type FulfillmentMethod,
  type PickupOptionLike,
  type PickupPoint,
} from "./pickup"

/**
 * Customer self-pickup — the DB-touching half (the pure rules are in
 * `pickup.ts`). Every function takes Medusa's remote query so routes,
 * subscribers and jobs share one implementation.
 *
 * Lives in utils/ on purpose: anything in src/subscribers/ is loaded AS a
 * subscriber and a bare helper there crashes boot.
 */

/** Minimal shape of Medusa's remote query we depend on (keeps tests light). */
export type GraphQuery = {
  graph: (args: {
    entity: string
    fields: string[]
    filters?: Record<string, unknown>
  }) => Promise<{ data: any[] }>
}

/** Ids of every (non-deleted) shipping option that is a pickup option.
 *  A handful of rows store-wide — no cache needed. */
export async function listPickupOptionIds(
  query: GraphQuery
): Promise<Set<string>> {
  const { data } = await query.graph({
    entity: "shipping_option",
    fields: ["id", "type.code", "data"],
  })
  return new Set(
    ((data ?? []) as PickupOptionLike[])
      .filter((o) => isPickupOption(o))
      .map((o) => o.id)
  )
}

/** The store's pickup point (Business Location), or null when none is set. */
export async function loadPickupPoint(
  query: GraphQuery
): Promise<PickupPoint | null> {
  const { data } = await query.graph({
    entity: "store",
    fields: ["id", "metadata"],
  })
  const metadata =
    (data?.[0]?.metadata as Record<string, unknown> | null | undefined) ?? null
  return pickupPointFrom(readBusinessLocation(metadata).location)
}

/** Delivery or pickup for one order, from the shipping method it was charged. */
export async function loadOrderFulfillmentMethod(
  query: GraphQuery,
  orderId: string,
  pickupOptionIds?: ReadonlySet<string>
): Promise<FulfillmentMethod> {
  const [ids, { data }] = await Promise.all([
    pickupOptionIds ? Promise.resolve(pickupOptionIds) : listPickupOptionIds(query),
    query.graph({
      entity: "order",
      filters: { id: orderId },
      fields: ["id", "metadata", "shipping_methods.shipping_option_id"],
    }),
  ])
  const order = data?.[0]
  return fulfillmentMethodOf(
    order?.shipping_methods,
    ids,
    order?.metadata?.fulfillment_method
  )
}
