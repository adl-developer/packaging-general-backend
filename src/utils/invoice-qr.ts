import QRCode from "qrcode"

/**
 * The invoice QR as a PNG buffer, for inline (Content-ID) embedding in the
 * invoice email. Encodes the opaque `?t=…&invoice=1` tracking link, so
 * scanning it opens the invoice — and carries no email address or order
 * number of its own.
 *
 * Rendered at ~6px per module and displayed at 150px, so it stays crisp on
 * high-DPI screens and still scans from a printed page.
 *
 * Never throws: a QR failure must not cost the customer their invoice. The
 * template degrades to a plain link when this returns null.
 */
export async function invoiceQrPng(url: string): Promise<Buffer | null> {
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
