/**
 * Platform fee configuration — pure rules for the admin portal's Platform
 * Settings screen and for the cart route that charges it.
 *
 * ⚠ THE CENTRAL FACT, and it is the opposite of the levies': Medusa has no
 * order-level fee. Tax is a first-class concept with a rate per region; a
 * platform fee is not a concept at all. So where `levies.ts` writes ONE number
 * onto a tax rate and lets Medusa charge it, this fee has to be charged the
 * only way Medusa charges anything — as a **line item on the cart**.
 *
 * That single implementation choice is what the rest of this file exists to
 * make safe:
 *   - the fee line is priced by us (`is_custom_price`), so Medusa's repricing
 *     pass leaves it alone;
 *   - it is flagged in its own metadata (`PLATFORM_FEE_ITEM_FLAG`), because
 *     once it is a line item it is indistinguishable from a product to every
 *     reader downstream — cart page, invoice, order emails — and every one of
 *     them has to be able to take it back out of the goods subtotal;
 *   - it is excluded from its OWN base, or each sync would charge a fee on the
 *     previous fee.
 *
 * The fee is a taxable supply: as a line item it picks up the Ghana tax
 * region's rate like any other, which is the correct Ghanaian treatment of a
 * service charge and also what keeps the invoice footing (`total − tax`
 * absorbs it without a special case).
 */

export type PlatformFee = {
  /** Percentage of the discounted goods subtotal. */
  percent: number
  /** Flat amount in GHS added on top, charged once per order. */
  fixed: number
}

/** The default, and what an unconfigured store keeps charging: nothing.
 *
 *  ⚠ Do NOT give this a "sensible" non-zero default. The mock the Settings
 *  screen was built against carried `platformFeePct: 5`, and a default like
 *  that reaching this constant would start charging every customer 5% the
 *  moment this shipped, with nobody having decided it. Zero is the only safe
 *  value for a fee nobody has set. */
export const NO_PLATFORM_FEE: PlatformFee = { percent: 0, fixed: 0 }

/** Key under `store.metadata`. Shared verbatim with the admin portal's
 *  `lib/data/platform.ts` and the storefront's sync call — the promo banner
 *  (`api/store/active-promotion/route.ts`) uses the same no-migration home. */
export const PLATFORM_FEE_KEY = "platform_fee"

/** Marker written onto the fee LINE ITEM's metadata. This is the only way to
 *  recognise the fee line after the cart becomes an order: it has no variant,
 *  no product, and a title an operator could rename. Every consumer that
 *  reports a goods subtotal must exclude lines carrying this flag. */
export const PLATFORM_FEE_ITEM_FLAG = "pg_platform_fee"

/** Customer-facing title of the fee line. Matches the row the invoice
 *  template and the storefront invoice dialog have always drawn. */
export const PLATFORM_FEE_TITLE = "Platform Fee"

/** Percentages carry at most 2 decimals, same rule as the levies — finer than
 *  that is a typo, and float noise on a charged amount is not worth it. */
const MAX_DECIMALS = 2
const MAX_PERCENT = 100
/** A flat fee larger than this is far likelier to be a pesewa/cedi mix-up than
 *  a real charge. Refused rather than saved. */
const MAX_FIXED = 10_000

const round2 = (n: number): number => Math.round(n * 100) / 100

export type PlatformFeeError = { field: keyof PlatformFee; message: string }

const LABEL: Record<keyof PlatformFee, string> = {
  percent: "Platform fee percentage",
  fixed: "Platform fee fixed amount",
}

export function validatePlatformFee(
  input: Partial<PlatformFee>
): PlatformFeeError[] {
  const errors: PlatformFeeError[] = []
  const fields: (keyof PlatformFee)[] = ["percent", "fixed"]

  for (const f of fields) {
    const v = input[f]
    if (typeof v !== "number" || !Number.isFinite(v)) {
      errors.push({ field: f, message: `${LABEL[f]} must be a number.` })
      continue
    }
    if (v < 0) {
      errors.push({ field: f, message: `${LABEL[f]} cannot be negative.` })
      continue
    }
    if (round2(v) !== v) {
      errors.push({
        field: f,
        message: `${LABEL[f]} can have at most ${MAX_DECIMALS} decimal places.`,
      })
    }
  }
  if (errors.length) return errors

  if ((input.percent as number) > MAX_PERCENT) {
    errors.push({
      field: "percent",
      message: `${LABEL.percent} cannot be more than ${MAX_PERCENT}%.`,
    })
  }
  if ((input.fixed as number) > MAX_FIXED) {
    errors.push({
      field: "fixed",
      message: `${LABEL.fixed} cannot be more than GH₵${MAX_FIXED.toLocaleString(
        "en-GH"
      )}. Check whether that figure is in cedis.`,
    })
  }
  return errors
}

/** Read the configured fee off store metadata.
 *
 *  A partial or malformed value is ignored WHOLE and falls back to zero, for
 *  the same reason `readLevies` ignores a half-read split: a fee assembled
 *  from one good field and one garbage one would charge a number nobody
 *  configured. Falling back to zero fails toward not charging, which is the
 *  only safe direction for a value read off free-form metadata. */
export function readPlatformFee(
  metadata: Record<string, unknown> | null
): PlatformFee {
  const raw = metadata?.[PLATFORM_FEE_KEY]
  if (!raw || typeof raw !== "object") return { ...NO_PLATFORM_FEE }
  const r = raw as Record<string, unknown>
  const percent = Number(r.percent)
  const fixed = Number(r.fixed)
  if (![percent, fixed].every((n) => Number.isFinite(n) && n >= 0)) {
    return { ...NO_PLATFORM_FEE }
  }
  if (percent > MAX_PERCENT || fixed > MAX_FIXED) {
    return { ...NO_PLATFORM_FEE }
  }
  return { percent: round2(percent), fixed: round2(fixed) }
}

/** Is a fee configured at all? Both components zero means the store charges no
 *  platform fee, and the fee line must be absent from the cart entirely —
 *  never present at GH₵0.00, which reads to a customer as a charge that
 *  failed to calculate. */
export function isPlatformFeeConfigured(fee: PlatformFee): boolean {
  return fee.percent > 0 || fee.fixed > 0
}

/** Does this line item carry the fee marker? Tolerates the metadata shapes
 *  Medusa round-trips through JSON (`true`, `"true"`). */
export function isPlatformFeeLine(item: {
  metadata?: Record<string, unknown> | null
}): boolean {
  const flag = item.metadata?.[PLATFORM_FEE_ITEM_FLAG]
  return flag === true || flag === "true"
}

export type FeeBaseLine = {
  unit_price?: number | string | null
  quantity?: number | string | null
  metadata?: Record<string, unknown> | null
}

/**
 * The amount the percentage applies to: goods only, after discount.
 *
 * Three exclusions, each deliberate:
 *   - **the fee line itself**, or every sync would compound the last one;
 *   - **delivery**, which is a pass-through cost — charging a platform fee on
 *     the courier's fee bills the customer for handling money we hand straight
 *     to the courier;
 *   - **the discount**, because a percentage of money that was never collected
 *     is a fee on a sale that didn't happen at that price.
 *
 * Tax is not in the base either, and cannot be: the fee is itself taxed, so
 * including tax would tax the fee twice over.
 */
export function platformFeeBase(
  lines: FeeBaseLine[],
  discountTotal = 0
): number {
  const goods = lines
    .filter((l) => !isPlatformFeeLine(l))
    .reduce(
      (sum, l) => sum + (Number(l.unit_price) || 0) * (Number(l.quantity) || 0),
      0
    )
  const discount = Number(discountTotal) || 0
  // A discount larger than the goods total (a fixed promo on a small cart)
  // must floor at zero rather than produce a NEGATIVE fee, which Medusa would
  // happily store as a line item that pays the customer.
  return Math.max(0, round2(goods - discount))
}

/**
 * The part of a cart's discount that came off the GOODS — what
 * `platformFeeBase` subtracts. Medusa's `discount_total` also counts discounts
 * on the shipping methods (a "Free shipping" promotion), and delivery is not in
 * the base, so taking its discount off the goods would shrink the fee by the
 * delivery price (2026-10-28).
 */
export function goodsDiscountTotal(
  discountTotal: number | string | null | undefined,
  shippingDiscountTotal: number | string | null | undefined = 0
): number {
  const all = Number(discountTotal) || 0
  const shipping = Number(shippingDiscountTotal) || 0
  return Math.max(0, round2(all - shipping))
}

/**
 * The fee to charge on a given base. Returns 0 when there is nothing to charge
 * a fee on — an empty cart, or a cart discounted to nothing. That guard is
 * what stops a FIXED fee standing alone as the only line on an otherwise empty
 * cart, which would let someone check out having bought nothing.
 */
export function computePlatformFee(base: number, fee: PlatformFee): number {
  const b = Number(base) || 0
  if (b <= 0) return 0
  const amount = round2((b * fee.percent) / 100 + fee.fixed)
  return amount > 0 ? amount : 0
}
