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
 *
 * ⚠ Unless zero IS the configured price (2026-10-28): with Settings → Platform
 * → Delivery quotes' "Fallback delivery fee" at 0, the Yango provider prices
 * every unquoted order (quotes off, no pin, outage…) at 0 on purpose. The guard
 * used to read that as a failure and attach the flat GH₵30 Standard Delivery
 * instead, so the admin's "every order pays GHS 0.00" was never what checkout
 * charged. The option's synced `data.pg_quote` (`utils/yango-option-sync.ts`)
 * says which zero is which; an option with no synced config keeps the guard.
 */
export type DeliveryOptionLike = {
  id: string
  name?: string | null
  price_type?: string | null
  data?: Record<string, unknown> | null
}

const isCalculated = (o: DeliveryOptionLike) => o.price_type === "calculated"

/** The admin set the fallback fee to 0, so a zero price is the charge, not a
 *  pricing failure. Only an explicit numeric 0 counts — a missing or
 *  malformed value means the provider fell back to its non-zero default. */
function zeroIsConfigured(option: DeliveryOptionLike): boolean {
  const quote = option.data?.pg_quote
  if (!quote || typeof quote !== "object") return false
  return (quote as Record<string, unknown>).fallback_fee === 0
}

export function chooseDeliveryOption<T extends DeliveryOptionLike>(
  options: readonly T[] | null | undefined
): T | null {
  const list = options ?? []
  return list.find(isCalculated) ?? list.find((o) => !isCalculated(o)) ?? null
}

/**
 * The flat option to re-attach when `attached` is a calculated option whose
 * method priced at zero (or no amount at all); null when nothing needs doing —
 * a real price, a zero the admin configured, a flat method, or no flat option
 * to fall back to.
 */
export function flatFallbackFor<T extends DeliveryOptionLike>(
  attached: DeliveryOptionLike,
  attachedAmount: number | string | null | undefined,
  options: readonly T[] | null | undefined
): T | null {
  if (!isCalculated(attached)) return null
  const amount = attachedAmount == null ? NaN : Number(attachedAmount)
  if (Number.isFinite(amount) && amount > 0) return null
  // A method with no amount at all is still unpriced, whatever the config.
  if (amount === 0 && zeroIsConfigured(attached)) return null
  return (options ?? []).find((o) => !isCalculated(o)) ?? null
}
