/**
 * GSM-7 safety for SMS bodies.
 *
 * An SMS is billed per segment: 160 characters when every character is in
 * the GSM 03.38 basic alphabet, but ONE character outside it (₵, an em dash,
 * a curly quote, an accented letter) switches the whole message to UCS-2 and
 * 70-character segments. The order confirmation with "GH₵563.12 … —" cost 4
 * segments where the same words cost 1 (seen on PG-2026-024, 2026-09-17).
 *
 * `toGsm7Safe` rewrites the usual offenders to their plain equivalents and
 * strips accents; anything still outside the alphabet is dropped rather than
 * left to flip the encoding. Cedi amounts must be written "GHS 563.12"
 * upstream (see sms/templates/order-sms.ts) — there is no GSM-7 cedi sign.
 */

// GSM 03.38 basic character set (no extension table — `{}[]~^\|€` cost two
// characters each and are avoided by the templates anyway).
const GSM7_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
  "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
const GSM7_EXTENSION = "\f^{}\\[~]|€"

const GSM7_SET = new Set([...GSM7_BASIC, ...GSM7_EXTENSION])

const REPLACEMENTS: Record<string, string> = {
  "—": "-",
  "–": "-",
  "‐": "-",
  "‘": "'",
  "’": "'",
  "‚": "'",
  "“": '"',
  "”": '"',
  "„": '"',
  "…": "...",
  "•": "*",
  " ": " ",
  "₦": "NGN ",
}

/** True when every character is in the GSM 03.38 alphabet (basic or extension). */
export function isGsm7(text: string): boolean {
  for (const ch of text) {
    if (!GSM7_SET.has(ch)) return false
  }
  return true
}

/** Rewrite `text` so it survives GSM-7 encoding without switching to UCS-2. */
export function toGsm7Safe(text: string): string {
  // "GH₵563.12" → "GHS 563.12" (not "GHGHS…"): the sign already carries the
  // "GH" when written the Ghanaian way. Any other lone ₵ becomes "GHS ".
  const prepared = text.replace(/GH₵\s?/g, "GHS ").replace(/₵\s?/g, "GHS ")
  let out = ""
  for (const raw of prepared) {
    const ch = REPLACEMENTS[raw] ?? raw
    if (isGsm7(ch)) {
      out += ch
      continue
    }
    // Strip accents ("Ọ" → "O", "é" stays — it IS in the alphabet).
    const base = ch.normalize("NFD").replace(/[̀-ͯ]/g, "")
    if (base && isGsm7(base)) out += base
    // else: drop it — a lone unknown symbol is not worth 2–3× the price.
  }
  return out
}
