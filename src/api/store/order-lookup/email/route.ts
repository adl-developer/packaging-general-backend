import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { EMAIL_MODULE } from "../../../../modules/email";
import EmailModuleService from "../../../../modules/email/service";
import { OrderInvoiceEmailSchema } from "../middlewares";
import { findOrderForLookup } from "../helpers";
import {
  invoiceQrPng,
  RECEIPT_QR_ENABLED,
} from "../../../../utils/invoice-qr";
import {
  buildOrderReceipt,
  RECEIPT_ORDER_FIELDS,
} from "../../../../utils/order-receipt";

/**
 * POST /store/order-lookup/email  { order_number, email }
 *
 * Emails the order's RECEIPT — the same tax document the storefront's receipt
 * dialog renders (Bill To, itemized lines, Ghana levy breakdown, E-VAT block,
 * QR), not a repeat of the order confirmation.
 *
 * Same shared-secret rule as the GET lookup: a miss on either field returns
 * the generic 404. The mail always goes to the ORDER's email (never an
 * arbitrary address), so this can't be used to exfiltrate order details
 * elsewhere. Rate-limited per IP (see middlewares.ts).
 *
 * ⚠ The document itself is assembled by `utils/order-receipt.ts`, shared with
 * the admin portal's Receipt view and its "Email to customer" button. Don't
 * reshape it here — three surfaces render this one document and a customer can
 * hold two of them at once.
 *
 * Returns 503 when the email transport isn't configured (e.g. SMTP creds not
 * set on the host) so the storefront can tell the customer to try again later.
 */
export async function POST(
  req: MedusaRequest<OrderInvoiceEmailSchema>,
  res: MedusaResponse
) {
  const { order_number, email } = req.validatedBody;
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER);

  const order = await findOrderForLookup(
    req.scope,
    order_number,
    email,
    RECEIPT_ORDER_FIELDS
  );

  const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE);
  if (!emailSvc.isEnabled()) {
    logger.warn?.(
      "[order-lookup-email] email transport not configured — returning 503"
    );
    return res.status(503).json({
      message:
        "Receipt emails are temporarily unavailable. Please try again later.",
    });
  }

  const receipt = await buildOrderReceipt(req.scope, order);

  const qrPng = await invoiceQrPng(receipt.receipt_url);
  // Only a genuine FAILURE is worth a warning. While `RECEIPT_QR_ENABLED` is
  // false the null is deliberate, and logging it on every send would train
  // whoever reads these logs to ignore the real thing.
  if (RECEIPT_QR_ENABLED && !qrPng) {
    // Degrades to a plain link in the template — worth knowing about, not
    // worth failing the send.
    logger.warn?.(
      `[order-lookup-email] QR generation failed for ${receipt.order_number}`
    );
  }

  const result = await emailSvc.sendOrderInvoice({
    to: order.email!,
    order_number: receipt.order_number,
    invoice_date: receipt.receipt_date,
    bill_to: receipt.bill_to,
    items: receipt.items,
    breakdown: receipt.breakdown,
    currency_code: receipt.currency_code,
    evat: receipt.evat,
    track_url: receipt.track_url,
    invoice_url: receipt.receipt_url,
    fulfillment_method: receipt.fulfillment_method,
    qr_png: qrPng,
  });

  if (!result.sent) {
    return res.status(503).json({
      message:
        "We couldn't send the receipt email right now. Please try again later.",
    });
  }

  return res.json({ sent: true });
}
