import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { EMAIL_MODULE } from "../../../../modules/email";
import EmailModuleService from "../../../../modules/email/service";
import { orderConfirmationEmail } from "../../../../modules/email/templates/order-confirmation";
import { OrderInvoiceEmailSchema } from "../middlewares";
import { findOrderForLookup } from "../helpers";
import { formatOrderNumber } from "../../../../utils/order-number";
import {
  ORDER_ITEM_DETAIL_FIELDS,
  orderItemQuantity,
  orderItemUnitPrice,
} from "../../../../utils/order-items";

/**
 * POST /store/order-lookup/email  { order_number, email }
 *
 * Emails the order's invoice/summary to the email the order was placed with.
 * Same shared-secret rule as the GET lookup: a miss on either field returns the
 * generic 404. The mail always goes to the ORDER's email (never an arbitrary
 * address), so this can't be used to exfiltrate order details elsewhere.
 * Rate-limited per IP (see middlewares.ts).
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

  const order = await findOrderForLookup(req.scope, order_number, email, [
    "id",
    "display_id",
    "created_at",
    "email",
    "currency_code",
    "subtotal",
    "shipping_subtotal",
    "tax_total",
    "discount_total",
    "total",
    "items.title",
    "items.product_title",
    "items.variant_title",
    "items.unit_price",
    "items.thumbnail",
    ...ORDER_ITEM_DETAIL_FIELDS,
    "shipping_address.first_name",
    "shipping_address.last_name",
    "shipping_address.address_1",
    "shipping_address.address_2",
    "shipping_address.city",
    "shipping_address.province",
    "shipping_address.postal_code",
    "shipping_address.country_code",
  ]);

  const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE);
  if (!emailSvc.isEnabled()) {
    logger.warn?.(
      "[order-lookup-email] email transport not configured — returning 503"
    );
    return res.status(503).json({
      message:
        "Invoice emails are temporarily unavailable. Please try again later.",
    });
  }

  const addr = order.shipping_address;
  const customerName =
    [addr?.first_name, addr?.last_name].filter(Boolean).join(" ") || "Customer";

  const formattedNumber = formatOrderNumber(
    order.display_id,
    order.created_at,
    order.id
  );

  const { html, text } = orderConfirmationEmail({
    customer_email: order.email!,
    customer_name: customerName,
    order_number: formattedNumber,
    items: (order.items ?? []).map((i) => ({
      title: i.product_title || i.title || "Item",
      variant: i.variant_title || null,
      quantity: orderItemQuantity(i),
      unit_price: orderItemUnitPrice(i),
      thumbnail: i.thumbnail || null,
    })),
    subtotal: Number(order.subtotal ?? 0),
    shipping_total: Number(order.shipping_subtotal ?? 0),
    tax_total: Number(order.tax_total ?? 0),
    discount_total: Number(order.discount_total ?? 0),
    total: Number(order.total ?? 0),
    currency_code: order.currency_code || "ghs",
    shipping_address: addr ?? null,
  });

  const result = await emailSvc.send({
    to: order.email!,
    subject: `Invoice for order ${formattedNumber} — Packaging General`,
    html,
    text,
    tag: "invoice-email",
  });

  if (!result.sent) {
    return res.status(503).json({
      message:
        "We couldn't send the invoice email right now. Please try again later.",
    });
  }

  return res.json({ sent: true });
}
