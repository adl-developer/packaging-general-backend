import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { UpdateCartWorkflowInputDTO } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  addShippingMethodToCartWorkflow,
  listShippingOptionsForCartWorkflow,
  updateCartWorkflow,
} from "@medusajs/medusa/core-flows"
import { refetchCart } from "@medusajs/medusa/api/store/carts/helpers"
import {
  chooseDeliveryOption,
  flatFallbackFor,
  type DeliveryOptionLike,
} from "../../../../../utils/delivery-option"
import {
  isPickupAvailable,
  partitionOptions,
  pickupShippingAddress,
  type CollectorInput,
  type FulfillmentMethod,
  type PickupOptionLike,
} from "../../../../../utils/pickup"
import {
  listPickupOptionIds,
  loadPickupPoint,
} from "../../../../../utils/pickup-options"
import { checkDeliveryArea, pinOf } from "../../../../../utils/delivery-area"
import { readDeliveryArea } from "../../../../admin/pg/settings/delivery-area"
import {
  fulfillmentRefusal,
  readFulfillmentMethods,
} from "../../../../admin/pg/settings/fulfillment-methods"
import type { DeliveryBodyType } from "./validators"

/**
 * POST /store/carts/:id/delivery?fields=… — the whole delivery step in ONE
 * request: save the addresses (and email), choose the delivery option, attach
 * it, verify its price, and return the cart.
 *
 * The storefront used to do this as four sequential HTTP calls — cart update,
 * list options, price the calculated option, attach — each a full round trip
 * plus its own Medusa request overhead (measured 2.3–2.7 s end to end after
 * the database fix, 2026-09-09). Here the same Medusa workflows run back to
 * back in-process, so the customer waits for the work once, not for four
 * trips around it.
 *
 * Behaviour preserved exactly:
 *  - addresses are written through `updateCartWorkflow`, the same workflow as
 *    `POST /store/carts/:id` (validation, customer linking, cart refresh);
 *  - the option is attached through `addShippingMethodToCartWorkflow`, the
 *    same workflow as `POST /store/carts/:id/shipping-methods`, which prices a
 *    calculated option itself (the Yango provider: live quote × markup, or the
 *    configured fallback fee — it never throws);
 *  - the choice rule is the storefront's (`utils/delivery-option.ts`): the
 *    calculated option first, else the flat "Standard Delivery";
 *  - a calculated method that priced at ZERO is never left on the cart — the
 *    flat option is attached in its place (`fell_back: true`), the fail-open
 *    guard the storefront has always had — UNLESS the option's synced config
 *    sets the fallback fee to 0, where zero is the admin's price (2026-10-28,
 *    see `utils/delivery-option.ts`);
 *  - no options at all → 409 with the storefront's message, nothing attached.
 *
 * Customer self-pickup (2026-09-22), `method: "pickup"`:
 *  - the shipping address becomes the store's PICKUP POINT (Business
 *    Location) with the collector's name/phone — see `pickupShippingAddress`;
 *  - the pickup option (shipping-option type code `pickup`) is attached;
 *  - no pickup point / no pickup phone / no pickup option → 409, nothing
 *    attached, so the customer can still choose delivery.
 * ⚠ And for delivery the pickup option is REMOVED from the candidate list
 * before choosing and before the zero-price fallback — otherwise a Yango
 * outage would fall back to free pickup (see `utils/pickup.ts`).
 *
 * Greater Accra only (2026-09-24): while Settings → Platform's switch is on,
 * a DELIVERY whose map pin is missing or outside Greater Accra is refused with
 * 409 BEFORE the cart is touched (`utils/delivery-area.ts`). Pickup is never
 * limited.
 *
 * Pickup / delivery switches (2026-10-12): a method switched off in Settings →
 * Platform is refused with 409 (both off → "not taking orders"), before the
 * cart is touched. See `admin/pg/settings/fulfillment-methods.ts`.
 *
 * `cart.metadata.fulfillment_method` records the choice for the storefront's
 * own prefill only. Ops and notifications never trust it — they read the
 * attached shipping option (`fulfillmentMethodOf`).
 */
const METHOD_FIELDS = [
  "shipping_methods.shipping_option_id",
  "shipping_methods.amount",
  "shipping_methods.name",
]

export const NO_DELIVERY_OPTIONS_MESSAGE =
  "No delivery options are available right now. Please contact support."

export const PICKUP_UNAVAILABLE_MESSAGE =
  "Pickup isn't available right now. Please choose delivery or contact support."

/** Machine-readable twin of the refusal message, for clients that can read
 *  the body. The storefront's SDK surfaces only the message, so it matches
 *  on that (see its `lib/delivery-area.ts`). */
function verdictCode(reason: "missing_pin" | "outside"): string {
  return reason === "outside" ? "outside_delivery_area" : "delivery_pin_missing"
}

type CartWithMethods = {
  shipping_methods?:
    | { shipping_option_id?: string | null; amount?: number | string | null; name?: string | null }[]
    | null
}

function withMethodFields(fields: string[] | undefined): string[] {
  const set = new Set(fields ?? [])
  for (const f of METHOD_FIELDS) set.add(f)
  return [...set]
}

function methodFor(cart: CartWithMethods, optionId: string) {
  return (cart.shipping_methods ?? []).find(
    (m) => m.shipping_option_id === optionId
  )
}

export async function POST(
  req: MedusaRequest<DeliveryBodyType>,
  res: MedusaResponse
) {
  const cartId = req.params.id
  const { method: requested, ...body } = req.validatedBody
  const fulfillment: FulfillmentMethod = requested ?? "delivery"
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const [pickupPoint, pickupIds, existing, stores] = await Promise.all([
    fulfillment === "pickup" ? loadPickupPoint(query) : Promise.resolve(null),
    fulfillment === "pickup"
      ? listPickupOptionIds(query)
      : Promise.resolve(new Set<string>()),
    query.graph({
      entity: "cart",
      filters: { id: cartId },
      fields: ["id", "metadata", "shipping_address.metadata"],
    }),
    // Both methods read the store now: the pickup/delivery switches apply to
    // either, the Greater Accra switch to delivery only.
    query.graph({ entity: "store", fields: ["id", "metadata"] }),
  ])
  const storeMetadata =
    (stores.data[0]?.metadata as Record<string, unknown> | null) ?? null

  // Settings → Platform pickup / delivery switches (client, 2026-10-12).
  // Refused BEFORE the cart is touched, like every other refusal here.
  const switchedOff = fulfillmentRefusal(readFulfillmentMethods(storeMetadata), fulfillment)
  if (switchedOff) {
    return res.status(409).json(switchedOff)
  }

  if (fulfillment === "delivery") {
    // Greater Accra only (client, 2026-09-24). Refused BEFORE the cart is
    // touched, like pickup's refusals. The pin checked is the one this request
    // saves, or — when it sends no address — the one already on the cart. An
    // address given by id (a string) carries no pin we can see: refused as
    // missing rather than waved through.
    const { accra_only } = readDeliveryArea(storeMetadata)
    const address =
      body.shipping_address !== undefined
        ? body.shipping_address
        : (existing.data?.[0] as { shipping_address?: unknown } | undefined)
            ?.shipping_address
    const verdict = checkDeliveryArea({ accraOnly: accra_only, ...pinOf(address) })
    if (!verdict.ok) {
      return res.status(409).json({ message: verdict.message, code: verdictCode(verdict.reason) })
    }
  }

  let update: Record<string, unknown> = { ...body }
  if (fulfillment === "pickup") {
    // Refused BEFORE the cart is touched, so a refusal leaves the customer's
    // delivery address and method exactly as they were.
    if (!isPickupAvailable(pickupPoint, pickupIds.size > 0) || !pickupPoint) {
      return res.status(409).json({ message: PICKUP_UNAVAILABLE_MESSAGE })
    }
    const collector: CollectorInput =
      body.shipping_address && typeof body.shipping_address === "object"
        ? (body.shipping_address as CollectorInput)
        : {}
    const address = pickupShippingAddress(pickupPoint, collector)
    update = {
      ...update,
      shipping_address: address,
      // Bill-to on the invoice: the collector at the pickup point, the same
      // "billing = shipping" rule the delivery step already follows.
      billing_address: address,
    }
  }
  // Cart metadata is merged by hand so the contact step's company/contact
  // keys survive (the workflow writes the object it is given).
  update.metadata = {
    ...((existing.data?.[0]?.metadata as Record<string, unknown> | null) ?? {}),
    fulfillment_method: fulfillment,
  }

  // Same payload shape `POST /store/carts/:id` hands the workflow (addresses
  // without ids = create-or-replace); the workflow's input type only spells
  // the update shape, hence the cast.
  await updateCartWorkflow(req.scope).run({
    input: { id: cartId, ...update } as unknown as UpdateCartWorkflowInputDTO,
  })

  const { result: options } = await listShippingOptionsForCartWorkflow(
    req.scope
  ).run({ input: { cart_id: cartId, is_return: false } })

  const { pickup, delivery } = partitionOptions(
    (options ?? []) as (DeliveryOptionLike & PickupOptionLike)[]
  )
  const listed: DeliveryOptionLike[] = delivery

  let chosen: DeliveryOptionLike | null
  if (fulfillment === "pickup") {
    if (!isPickupAvailable(pickupPoint, !!pickup)) {
      return res.status(409).json({ message: PICKUP_UNAVAILABLE_MESSAGE })
    }
    chosen = pickup
  } else {
    chosen = chooseDeliveryOption(listed)
  }
  if (!chosen) {
    return res.status(409).json({ message: NO_DELIVERY_OPTIONS_MESSAGE })
  }

  const fields = withMethodFields(req.queryConfig?.fields)

  const attach = async (option: DeliveryOptionLike) => {
    await addShippingMethodToCartWorkflow(req.scope).run({
      input: { cart_id: cartId, options: [{ id: option.id }] },
    })
    return (await refetchCart(cartId, req.scope, fields)) as CartWithMethods &
      Record<string, unknown>
  }

  let attached = chosen
  let cart = await attach(chosen)
  let fellBack = false

  // Pickup is a flat GH₵0 option by design — the zero-price guard is for a
  // calculated DELIVERY option that failed to price, and never considers the
  // pickup option as its fallback (`listed` excludes it).
  const fallback =
    fulfillment === "pickup"
      ? null
      : flatFallbackFor(chosen, methodFor(cart, chosen.id)?.amount, listed)
  if (fallback) {
    attached = fallback
    cart = await attach(fallback)
    fellBack = true
  }

  const method = methodFor(cart, attached.id)
  return res.json({
    cart,
    delivery: {
      method: fulfillment,
      option_id: attached.id,
      name: method?.name ?? attached.name ?? null,
      price_type: attached.price_type ?? null,
      amount: Number(method?.amount ?? 0),
      fell_back: fellBack,
    },
  })
}
