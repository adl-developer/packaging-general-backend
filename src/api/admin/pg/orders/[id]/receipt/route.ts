import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { invoiceQrPng } from "../../../../../../utils/invoice-qr"
import {
  buildOrderReceipt,
  RECEIPT_ORDER_FIELDS,
  type ReceiptOrder,
} from "../../../../../../utils/order-receipt"

/**
 * GET /admin/pg/orders/:id/receipt
 *
 * The customer's receipt for this order, exactly as the customer sees it —
 * same builder as the emailed one (`utils/order-receipt.ts`), so what an
 * operator reads on a support call is what the customer is holding.
 *
 * Deliberately a SEPARATE call from `GET /admin/pg/orders/:id`: it costs a
 * levy-configuration read and an HMAC-signed URL, and most opens of the order
 * dialog never look at the receipt.
 *
 * ⚠ Fetch with `RECEIPT_ORDER_FIELDS` and nothing less. Dropping
 * `items.metadata` in particular loses the platform-fee flag, which silently
 * bills the fee twice on the document.
 */
export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const {
    data: [order],
  } = await query.graph({
    entity: "order",
    filters: { id: req.params.id },
    fields: RECEIPT_ORDER_FIELDS,
  })

  if (!order) {
    res.status(404).json({ message: "Order not found." })
    return
  }

  const receipt = await buildOrderReceipt(
    req.scope,
    order as unknown as ReceiptOrder
  )

  // The QR is rendered HERE rather than in the portal so the admin app needs
  // no QR dependency of its own — and, more to the point, so the code an
  // operator is looking at comes from the same generator and the same payload
  // as the one in the customer's email. Null when generation fails; the view
  // degrades to no QR block, never a broken image.
  //
  // ⚠ Currently ALWAYS null: the receipt QR is switched off in
  // `utils/invoice-qr.ts` (`RECEIPT_QR_ENABLED`, client decision 2026-08-11).
  // The call stays so restoring it is one constant, not a code change here.
  const qrPng = await invoiceQrPng(receipt.receipt_url)

  res.json({
    receipt,
    qr_png_data_url: qrPng
      ? `data:image/png;base64,${qrPng.toString("base64")}`
      : null,
    email: (order as { email?: string }).email ?? null,
  })
}
