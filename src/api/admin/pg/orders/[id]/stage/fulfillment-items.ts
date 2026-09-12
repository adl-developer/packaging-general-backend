/**
 * Which lines go into which fulfillment when the admin moves an order along.
 *
 * Medusa refuses a fulfillment that mixes shippable goods with non-shippable
 * lines ("Fulfillment can only be created entirely with items with shipping or
 * items without shipping"). Our platform fee is exactly such a line
 * (`requires_shipping: false`, see utils/cart-charges.ts) — a service charge,
 * not a product — so it gets its OWN fulfillment, created and progressed
 * silently, while the goods fulfillment is the one the customer hears about.
 *
 * Pure helpers, unit-tested; medusa-sync.ts does the workflow calls.
 */

export type FulfillableLine = {
  id: string
  /** Medusa default is true; only an explicit false is a service line. */
  requires_shipping?: boolean | null
  /** Medusa's quantities are BigNumber-ish; Number() them, don't trust the type. */
  detail?: { quantity?: unknown; fulfilled_quantity?: unknown } | null
}

export type FulfillmentItem = { id: string; quantity: number }

export function partitionFulfillmentItems(
  items: (FulfillableLine | null | undefined)[] | null | undefined
): { goods: FulfillmentItem[]; services: FulfillmentItem[] } {
  const goods: FulfillmentItem[] = []
  const services: FulfillmentItem[] = []
  for (const line of items ?? []) {
    if (!line) continue
    const quantity = Math.max(
      0,
      Number(line.detail?.quantity ?? 0) - Number(line.detail?.fulfilled_quantity ?? 0)
    )
    if (quantity <= 0) continue
    ;(line.requires_shipping === false ? services : goods).push({ id: line.id, quantity })
  }
  return { goods, services }
}

/**
 * `no_notification` value for a workflow call on this fulfillment: a service
 * fulfillment never notifies (the goods one carries the customer's update);
 * a goods fulfillment notifies unless the stage move itself is a silent
 * catch-up. `undefined` rather than false so Medusa's default applies.
 */
export function silentFor(
  fulfillment: { requires_shipping?: boolean | null },
  silent: boolean
): true | undefined {
  return fulfillment.requires_shipping === false || silent ? true : undefined
}
