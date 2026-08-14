/**
 * MOQ tiers — quantity-bracketed price multipliers on a product.
 *
 * Stored in `product.metadata.tiers` (the key every product has carried as
 * `[]` since the 2026-07-24 removal; re-populated 2026-08-14 with client
 * approval). Shape: `{ minQuantity, maxQuantity, priceMultiplier, label }`,
 * camelCase, `maxQuantity: null` meaning "no maximum".
 *
 * ⚠ The multiplier applies to the VARIANT's own flat GHS price. This is NOT
 * the rejected 2026-07 model (basePrice × size × material × tier) — per-variant
 * pricing stays the source of truth and a product with no tiers behaves
 * exactly as before.
 *
 * ⚠ DUPLICATED (by necessity, separate repos) in
 * `storefront/src/lib/moq-tiers.ts` — same rules, same rounding. A change here
 * that doesn't land there shows customers one price and charges another.
 * `POST /store/carts/:id/moq-tiers` is what actually charges; the storefront
 * copy only displays.
 */

export type MoqTier = {
  /** First quantity the tier applies to. Positive integer. */
  minQuantity: number
  /** Last quantity the tier applies to, or null for no maximum. */
  maxQuantity: number | null
  /** Applied to the variant's base unit price. 1.0 = base price. */
  priceMultiplier: number
  /** Display label, e.g. "50-199 units". */
  label: string
}

/** "50-199 units" / "1000+ units" — also what the admin form suggests. */
export function tierLabel(tier: {
  minQuantity: number
  maxQuantity: number | null
}): string {
  return tier.maxQuantity === null
    ? `${tier.minQuantity}+ units`
    : `${tier.minQuantity}-${tier.maxQuantity} units`
}

/**
 * Metadata → tiers, defensively. Metadata is untrusted at read time (older
 * writers, hand edits), so a malformed entry is DROPPED rather than allowed to
 * produce a NaN price — a product with unreadable tiers sells at base price,
 * which fails toward charging more, never toward a broken checkout.
 */
export function parseMoqTiers(value: unknown): MoqTier[] {
  if (!Array.isArray(value)) return []

  const tiers: MoqTier[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue
    const raw = entry as Record<string, unknown>

    const minQuantity = Number(raw.minQuantity)
    if (!Number.isInteger(minQuantity) || minQuantity < 1) continue

    const maxRaw = raw.maxQuantity
    const maxQuantity =
      maxRaw === null || maxRaw === undefined || maxRaw === ""
        ? null
        : Number(maxRaw)
    if (maxQuantity !== null) {
      if (!Number.isInteger(maxQuantity) || maxQuantity < minQuantity) continue
    }

    const priceMultiplier = Number(raw.priceMultiplier)
    if (!Number.isFinite(priceMultiplier) || priceMultiplier <= 0) continue

    const label =
      typeof raw.label === "string" && raw.label.trim()
        ? raw.label.trim()
        : tierLabel({ minQuantity, maxQuantity })

    tiers.push({ minQuantity, maxQuantity, priceMultiplier, label })
  }

  return tiers.sort((a, b) => a.minQuantity - b.minQuantity)
}

/**
 * The tier a quantity falls in, or null when none does — below the first
 * tier, inside a gap, or on an empty list — in which case the base price
 * applies unchanged.
 */
export function tierFor(tiers: MoqTier[], quantity: number): MoqTier | null {
  if (!Number.isFinite(quantity) || quantity < 1) return null
  return (
    tiers.find(
      (t) =>
        quantity >= t.minQuantity &&
        (t.maxQuantity === null || quantity <= t.maxQuantity)
    ) ?? null
  )
}

/**
 * Unit price for a quantity: base × the matching tier's multiplier, rounded
 * to 2dp. GHS has two decimals and Paystack takes minor units — an unrounded
 * float here becomes `amount must be an integer` at Pay time (the same class
 * of bug `scripts/patch-paystack-rounding.mjs` exists for).
 */
export function tieredUnitPrice(
  basePrice: number,
  tiers: MoqTier[],
  quantity: number
): number {
  const tier = tierFor(tiers, quantity)
  if (!tier) return basePrice
  return Math.round(basePrice * tier.priceMultiplier * 100) / 100
}

// ── Cart repricing ──────────────────────────────────────────────────────────

/** Marks a line whose unit price was set by the tier sync. Without it a line
 *  could not be told apart from one custom-priced for some other reason, and
 *  removing a product's tiers could never walk its cart lines back to base. */
export const MOQ_TIERED_LINE_FLAG = "pg_moq_tiered"

export type TierableLine = {
  id: string
  variant_id?: string | null
  product_id?: string | null
  quantity?: number | string | null
  unit_price?: number | string | null
  metadata?: Record<string, unknown> | null
}

export type TierRepricing = {
  itemId: string
  /** GHS major units, 2dp. */
  unitPrice: number
  /** New value for the line's `pg_moq_tiered` flag. */
  tiered: boolean
}

const round2 = (n: number): number => Math.round(n * 100) / 100

/**
 * The unit-price updates that bring a cart's goods lines into agreement with
 * their products' tiers. Pure — the route feeds it lines, tiers and base
 * prices, and executes what comes back.
 *
 * ⚠ A line is only ever touched when its product HAS tiers, or when WE priced
 * it before (`pg_moq_tiered`). Everything else stays Medusa-priced — this
 * must never become a general repricing pass. Unknown base prices are skipped
 * too: failing toward the price already on the line beats guessing on the
 * money path.
 */
export function planTierRepricing(
  lines: TierableLine[],
  tiersByProduct: Map<string, MoqTier[]>,
  basePriceByVariant: Map<string, number>
): TierRepricing[] {
  const plan: TierRepricing[] = []

  for (const line of lines) {
    if (!line.variant_id || !line.product_id) continue
    if (line.metadata?.pg_platform_fee) continue

    const tiers = tiersByProduct.get(line.product_id) ?? []
    const wasTiered = line.metadata?.[MOQ_TIERED_LINE_FLAG] === true
    if (!tiers.length && !wasTiered) continue

    const base = basePriceByVariant.get(line.variant_id)
    if (base === undefined) continue

    const quantity = Number(line.quantity)
    const desired = tieredUnitPrice(base, tiers, quantity)
    const current = round2(Number(line.unit_price) || 0)
    if (current === desired) continue

    plan.push({
      itemId: line.id,
      unitPrice: desired,
      tiered: desired !== base,
    })
  }

  return plan
}
