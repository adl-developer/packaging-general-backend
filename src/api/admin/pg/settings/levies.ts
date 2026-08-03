/**
 * Ghana levy configuration — pure rules for the admin portal's Platform
 * Settings screen.
 *
 * ⚠ THE CENTRAL FACT: Medusa charges ONE rate per tax region. There is no
 * concept of stacked levies. VAT / NHIL / GETFund are a PRESENTATION split of
 * that single rate, which is exactly how `utils/invoice-breakdown.ts` already
 * itemises a charged `tax_total`.
 *
 * So "configuring the levies" means two writes that must never disagree:
 *   1. the SUM becomes the tax region's rate — the number actually charged;
 *   2. the three components are stored alongside it, and every invoice splits
 *      the charged tax by those components.
 *
 * Act 1151, effective 2026-01-01: VAT 15 + NHIL 2.5 + GETFund 2.5, applied to
 * the same base with no cascading, so the effective rate is their straight
 * sum: 20%.
 */

export type Levies = { vat: number; nhil: number; getfund: number }

/** Act 1151. Used when a tax rate carries no stored split. */
export const STATUTORY_LEVIES: Levies = { vat: 15, nhil: 2.5, getfund: 2.5 }

/** Rates are percentages with at most 2 decimals; anything finer is a typo,
 *  and float noise in a charged rate is not worth the risk. */
const MAX_DECIMALS = 2
const MAX_TOTAL = 100

export function effectiveRate(levies: Levies): number {
  // Two decimals: 15 + 2.5 + 2.5 in floating point is exactly 20, but
  // 7.35 + 2.4 + 0.25 is 9.999999999999998. Rounding here is what stops a
  // rate like that reaching Paystack.
  return round2(levies.vat + levies.nhil + levies.getfund)
}

export type LevyError = { field: keyof Levies | "total"; message: string }

export function validateLevies(input: Partial<Levies>): LevyError[] {
  const errors: LevyError[] = []
  const fields: (keyof Levies)[] = ["vat", "nhil", "getfund"]
  const label: Record<keyof Levies, string> = {
    vat: "VAT",
    nhil: "NHIL",
    getfund: "GETFund",
  }

  for (const f of fields) {
    const v = input[f]
    if (typeof v !== "number" || !Number.isFinite(v)) {
      errors.push({ field: f, message: `${label[f]} must be a number.` })
      continue
    }
    if (v < 0) {
      errors.push({ field: f, message: `${label[f]} cannot be negative.` })
    }
    if (round2(v) !== v) {
      errors.push({
        field: f,
        message: `${label[f]} can have at most ${MAX_DECIMALS} decimal places.`,
      })
    }
  }
  if (errors.length) return errors

  const total = effectiveRate(input as Levies)
  if (total > MAX_TOTAL) {
    errors.push({
      field: "total",
      message: `The three levies add up to ${total}%, which is more than 100%.`,
    })
  }
  // All three at zero would silently stop charging tax on every order. That is
  // a decision nobody makes by accident, so it is refused rather than saved.
  if (total === 0) {
    errors.push({
      field: "total",
      message:
        "The levies add up to 0% — that would stop charging tax entirely. Set at least one rate.",
    })
  }
  return errors
}

/** Read a stored split off tax-rate metadata, falling back to the statutory
 *  one. A partial or malformed value is ignored WHOLE rather than merged: a
 *  half-read split would produce components that don't sum to the charged
 *  rate, which is the one outcome this module exists to prevent. */
export function readLevies(metadata: Record<string, unknown> | null): Levies {
  const raw = metadata?.levies
  if (!raw || typeof raw !== "object") return { ...STATUTORY_LEVIES }
  const r = raw as Record<string, unknown>
  const vat = Number(r.vat)
  const nhil = Number(r.nhil)
  const getfund = Number(r.getfund)
  if (![vat, nhil, getfund].every((n) => Number.isFinite(n) && n >= 0)) {
    return { ...STATUTORY_LEVIES }
  }
  return { vat, nhil, getfund }
}

/**
 * Does the split we would itemise actually add up to the rate being charged?
 *
 * This is not hypothetical. The live Ghana region was seeded at **21.9%** (the
 * pre-Act-1151 cascading rate) and carries no stored split, so it itemises as
 * 15 + 2.5 + 2.5 = 20 while charging 21.9. Every invoice for those orders
 * silently under-states the tax by 1.9 points. The screen must show that
 * rather than display a tidy 20% over a rate that isn't 20%.
 */
export function reconcile(
  chargedRate: number,
  levies: Levies
): { ok: true } | { ok: false; chargedRate: number; levyTotal: number } {
  const levyTotal = effectiveRate(levies)
  const charged = round2(chargedRate)
  return charged === levyTotal
    ? { ok: true }
    : { ok: false, chargedRate: charged, levyTotal }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}
