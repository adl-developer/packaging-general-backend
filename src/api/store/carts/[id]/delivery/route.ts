import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { UpdateCartWorkflowInputDTO } from "@medusajs/framework/types"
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
 *    guard the storefront has always had;
 *  - no options at all → 409 with the storefront's message, nothing attached.
 */
const METHOD_FIELDS = [
  "shipping_methods.shipping_option_id",
  "shipping_methods.amount",
  "shipping_methods.name",
]

export const NO_DELIVERY_OPTIONS_MESSAGE =
  "No delivery options are available right now. Please contact support."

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
  const body = req.validatedBody

  // Same payload shape `POST /store/carts/:id` hands the workflow (addresses
  // without ids = create-or-replace); the workflow's input type only spells
  // the update shape, hence the cast.
  await updateCartWorkflow(req.scope).run({
    input: { id: cartId, ...body } as unknown as UpdateCartWorkflowInputDTO,
  })

  const { result: options } = await listShippingOptionsForCartWorkflow(
    req.scope
  ).run({ input: { cart_id: cartId, is_return: false } })

  const listed = (options ?? []) as DeliveryOptionLike[]
  const chosen = chooseDeliveryOption(listed)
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

  const fallback = flatFallbackFor(
    chosen,
    methodFor(cart, chosen.id)?.amount,
    listed
  )
  if (fallback) {
    attached = fallback
    cart = await attach(fallback)
    fellBack = true
  }

  const method = methodFor(cart, attached.id)
  return res.json({
    cart,
    delivery: {
      option_id: attached.id,
      name: method?.name ?? attached.name ?? null,
      price_type: attached.price_type ?? null,
      amount: Number(method?.amount ?? 0),
      fell_back: fellBack,
    },
  })
}
