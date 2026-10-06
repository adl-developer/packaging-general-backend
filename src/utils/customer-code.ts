import { randomCode } from "./order-number"

/**
 * The admin-only Customer ID, e.g. "C-TLRA-1Y8H" (client's manager,
 * 2026-10-06): "C-", two company letters, two person letters, "-", four
 * random characters from the order-number alphabet (no I, L, O, U).
 *
 *   Company letters  first letter of the first two words
 *                    ("Tom Limited" → TL, "Kofi Foods Enterprise" → KF);
 *                    a one-word company → its first two letters ("Accra" → AC);
 *                    no company → "IN" (individual).
 *   Person letters   first name + last name initials ("Rachael Adjei-Mensah"
 *                    → RA); a single name → its first two letters
 *                    ("Kwame" → KW); no name at all → the email's first two
 *                    letters.
 *
 * Accents are dropped (É → E) and anything that isn't A–Z is ignored, so
 * "T&L Packaging" reads as the words "TL" and "Packaging" → TP. A part with
 * only one usable letter is padded with X.
 *
 * ⚠ The result is assigned ONCE per email and never recomputed (see
 * modules/order-ops/models/customer-reference.ts).
 */

export const CUSTOMER_CODE_PREFIX = "C-"
const SUFFIX_LENGTH = 4
const INDIVIDUAL = "IN"

export type CustomerCodeInput = {
  company?: string | null
  first_name?: string | null
  last_name?: string | null
  /** Used when first/last aren't separately known (e.g. "Contact person"). */
  full_name?: string | null
  email?: string | null
}

/** Upper-case A–Z words, accents stripped, empty words dropped. */
function letterWords(text: string | null | undefined): string[] {
  return (text ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^A-Z]/g, ""))
    .filter(Boolean)
}

const pad = (letters: string) => (letters + "XX").slice(0, 2)

export function companyLetters(company: string | null | undefined): string {
  const words = letterWords(company)
  if (words.length === 0) return INDIVIDUAL
  if (words.length === 1) return pad(words[0].slice(0, 2))
  return words[0][0] + words[1][0]
}

export function personLetters(input: CustomerCodeInput): string {
  const first = letterWords(input.first_name)
  const last = letterWords(input.last_name)
  if (first.length && last.length) {
    return first[0][0] + last[last.length - 1][0]
  }
  // One of the two, or a single full-name string: first + last word.
  const words = [...first, ...last]
  const full = words.length ? words : letterWords(input.full_name)
  if (full.length >= 2) return full[0][0] + full[full.length - 1][0]
  if (full.length === 1) return pad(full[0].slice(0, 2))
  const local = (input.email ?? "").split("@")[0]
  return pad(letterWords(local).join("").slice(0, 2))
}

/** "TLRA" for Tom Limited / Rachael Adjei. */
export function customerCodeLetters(input: CustomerCodeInput): string {
  return companyLetters(input.company) + personLetters(input)
}

export function generateCustomerCode(letters: string): string {
  return `${CUSTOMER_CODE_PREFIX}${letters}-${randomCode(SUFFIX_LENGTH)}`
}

/** "c-tlra-1y8h", "C TLRA 1Y8H", "CTLRA1Y8H" → "C-TLRA-1Y8H"; null when the
 *  text isn't shaped like a Customer ID. For search. */
export function parseCustomerCode(input: string): string | null {
  const compact = input.toUpperCase().replace(/[\s\-_#]/g, "")
  const m = /^C([A-Z]{4})([0-9A-Z]{4})$/.exec(compact)
  if (!m) return null
  const suffix = m[2].replace(/O/g, "0").replace(/[IL]/g, "1")
  return `${CUSTOMER_CODE_PREFIX}${m[1]}-${suffix}`
}
