import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../../../../../../../modules/email"
import type EmailModuleService from "../../../../../../../modules/email/service"
import { ORDER_OPS_MODULE } from "../../../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../../../modules/order-ops/service"
import {
  invoiceQrPng,
  RECEIPT_QR_ENABLED,
} from "../../../../../../../utils/invoice-qr"
import {
  buildOrderReceipt,
  RECEIPT_ORDER_FIELDS,
  type ReceiptOrder,
} from "../../../../../../../utils/order-receipt"
import { resolveActor } from "../../../../helpers"

/**
 * POST /admin/pg/orders/:id/receipt/email
 *
 * Emails the customer their receipt, on an operator's behalf — the same
 * document, from the same builder, as the customer's own "Email Receipt"
 * button on the tracking page.
 *
 * ⚠ It goes to the ORDER's own email address and nowhere else. There is
 * deliberately no recipient in the request body: an admin screen that can mail
 * a customer's order details to an arbitrary address is an exfiltration tool,
 * and staff accounts get phished. Same rule the guest route enforces.
 *
 * Every send is recorded on the order's activity timeline, because this is
 * outbound mail to a customer with no undo — "who sent them a receipt, and
 * when" has to be answerable later.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)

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

  const to = (order as { email?: string | null }).email
  if (!to) {
    // A guest order placed without an email can't be mailed. Say so plainly
    // rather than 500ing on a null recipient deep inside the transport.
    res.status(422).json({
      message:
        "This order has no email address on it, so the receipt can't be emailed.",
    })
    return
  }

  const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE)
  if (!emailSvc.isEnabled()) {
    logger.warn?.(
      "[admin-receipt-email] email transport not configured — returning 503"
    )
    res.status(503).json({
      message:
        "Email isn't configured on this environment, so the receipt can't be sent.",
    })
    return
  }

  const receipt = await buildOrderReceipt(
    req.scope,
    order as unknown as ReceiptOrder
  )

  const qrPng = await invoiceQrPng(receipt.receipt_url)
  // Only a genuine FAILURE is worth a warning — while `RECEIPT_QR_ENABLED` is
  // false the null is deliberate.
  if (RECEIPT_QR_ENABLED && !qrPng) {
    // Degrades to a plain link in the template — worth knowing about, not
    // worth failing the send.
    logger.warn?.(
      `[admin-receipt-email] QR generation failed for ${receipt.order_number}`
    )
  }

  const result = await emailSvc.sendOrderInvoice({
    to,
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
  })

  if (!result.sent) {
    res.status(503).json({
      message:
        "We couldn't send the receipt right now. Please try again in a moment.",
    })
    return
  }

  // Audit trail — after a confirmed send, never before, so the timeline can't
  // claim mail that never left. A failure to record it must not turn a sent
  // receipt into a reported error: the customer already has the email.
  try {
    const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)
    const actor = await resolveActor(req)
    await orderOps.ensureAssignment(req.params.id)
    await orderOps.createOrderActivities({
      order_id: req.params.id,
      type: "note",
      actor_id: actor.id,
      actor_name: actor.name,
      detail: `Receipt emailed to ${to}`,
    })
  } catch (err) {
    logger.error?.(
      `[admin-receipt-email] sent to ${to} for ${receipt.order_number} but the activity record failed`,
      err as Error
    )
  }

  res.json({ sent: true, to })
}
