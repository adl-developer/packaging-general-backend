import QRCode from "qrcode"

/**
 * ⚠⚠ THE RECEIPT QR IS TURNED OFF (client decision, 2026-08-11).
 *
 * Flip `RECEIPT_QR_ENABLED` back to `true` to restore it everywhere at once —
 * this constant is the single switch for the whole backend, because every
 * caller goes through `invoiceQrPng` below.
 *
 * WHY IT IS OFF: the client's reading of GRA guidance is that a business under
 * the GH¢750k turnover threshold doesn't need the QR yet.
 *
 * ⚠ Read that reason carefully before acting on it. GRA's requirement is about
 * the **E-VAT fiscal QR**, which we have never issued — the E-VAT block on the
 * receipt is still all "—" pending GRA onboarding. THIS QR is our own
 * convenience feature: it encodes the opaque `?t=…&invoice=1` tracking link so
 * a customer can reopen their receipt on a phone. Removing it discharges no
 * compliance obligation and creates none. It is off because the client asked
 * for it to be off.
 *
 * Turning it off is safe by construction: every consumer already had to handle
 * a null return (QR generation was always allowed to fail), and the email
 * template degrades to a plain "Open this receipt on your phone" link rather
 * than a broken image.
 *
 * The two storefront/admin mirrors must be flipped with it:
 *   - storefront `src/components/track-order/invoice-dialog.tsx` (RECEIPT_QR_ENABLED)
 *   - the admin portal reads its QR from `GET /admin/pg/orders/:id/receipt`,
 *     which goes through this module, so it needs no switch of its own.
 */
// Annotated `boolean`, not left to infer the literal `false`: the literal type
// makes every guard downstream look like dead code to TypeScript and to lint,
// which is noise now and a trap when the flag flips back.
export const RECEIPT_QR_ENABLED: boolean = false

/**
 * The receipt QR as a PNG buffer, for inline (Content-ID) embedding in the
 * receipt email. Encodes the opaque `?t=…&invoice=1` tracking link, so
 * scanning it opens the receipt — and carries no email address or order
 * number of its own.
 *
 * Rendered at ~6px per module and displayed at 150px, so it stays crisp on
 * high-DPI screens and still scans from a printed page.
 *
 * Never throws: a QR failure must not cost the customer their receipt. The
 * template degrades to a plain link when this returns null — which is also
 * what happens while `RECEIPT_QR_ENABLED` is false.
 */
export async function invoiceQrPng(url: string): Promise<Buffer | null> {
  // Belt and braces: callers also check the flag so they don't log a false
  // "generation failed", but no caller can accidentally emit a QR while this
  // is off.
  if (!RECEIPT_QR_ENABLED) return null

  try {
    return await QRCode.toBuffer(url, {
      type: "png",
      errorCorrectionLevel: "M",
      margin: 1,
      scale: 6,
      color: { dark: "#3d3428ff", light: "#ffffffff" },
    })
  } catch {
    return null
  }
}
