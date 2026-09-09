/**
 * Which shipping option checkout attaches to a cart — the backend twin of the
 * storefront's `lib/shipping-option.ts`, used by `POST /store/carts/:id/delivery`
 * so the choice is made in ONE request instead of the storefront's
 * list → calculate → attach sequence.
 *
 * Rule: prefer the calculated option (the Yango one — the provider prices it
 * live at quote × markup, or at the configured fallback fee, and never throws);
 * otherwise the flat "Standard Delivery"; otherwise none. Because the choice is
 * made BEFORE pricing (Medusa's attach workflow prices the option itself), the
 * route re-checks the attached amount afterwards: a calculated method that
 * came back at zero is replaced by the flat option (`flatFallbackFor`) — the
 * fail-open case the storefront has always guarded against.
 */
export type DeliveryOptionLike = {
  id: string
  name?: string | null
  price_type?: string | null
}

const isCalculated = (o: DeliveryOptionLike) => o.price_type === "calculated"

export function chooseDeliveryOption<T extends DeliveryOptionLike>(
  options: readonly T[] | null | undefined
): T | null {
  const list = options ?? []
  return list.find(isCalculated) ?? list.find((o) => !isCalculated(o)) ?? null
}

/**
 * The flat option to re-attach when `attached` is a calculated option whose
 * method priced at zero (or no amount at all); null when nothing needs doing —
 * a real price, a flat method, or no flat option to fall back to.
 */
export function flatFallbackFor<T extends DeliveryOptionLike>(
  attached: DeliveryOptionLike,
  attachedAmount: number | string | null | undefined,
  options: readonly T[] | null | undefined
): T | null {
  if (!isCalculated(attached)) return null
  const amount = Number(attachedAmount)
  if (Number.isFinite(amount) && amount > 0) return null
  return (options ?? []).find((o) => !isCalculated(o)) ?? null
}
