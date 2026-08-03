import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { EMAIL_MODULE } from "../../../../modules/email";
import EmailModuleService from "../../../../modules/email/service";
import { InvoiceItemLine } from "../../../../modules/email/templates/order-invoice";
import { OrderInvoiceEmailSchema } from "../middlewares";
import { findOrderForLookup, LookupOrderItem } from "../helpers";
import { formatOrderNumber } from "../../../../utils/order-number";
import { invoiceBreakdown } from "../../../../utils/invoice-breakdown";
import { getConfiguredLevies } from "../../../../utils/levy-config";
import { invoiceQrPng } from "../../../../utils/invoice-qr";
import {
  buildInvoiceUrl,
  buildTrackUrl,
} from "../../../../utils/order-tracking-token";
import {
  ORDER_ITEM_DETAIL_FIELDS,
  orderItemQuantity,
  orderItemUnitPrice,
} from "../../../../utils/order-items";

/**
 * POST /store/order-lookup/email  { order_number, email }
 *
 * Emails the order's INVOICE — the same tax document the storefront's invoice
 * dialog renders (Bill To, itemized lines, Ghana levy breakdown, E-VAT block,
 * QR), not a repeat of the order confirmation.
 *
 * Same shared-secret rule as the GET lookup: a miss on either field returns
 * the generic 404. The mail always goes to the ORDER's email (never an
 * arbitrary address), so this can't be used to exfiltrate order details
 * elsewhere. Rate-limited per IP (see middlewares.ts).
 *
 * Returns 503 when the email transport isn't configured (e.g. SMTP creds not
 * set on the host) so the storefront can tell the customer to try again later.
 */

const invoiceDateFmt = new Intl.DateTimeFormat("en-GH", {
  day: "numeric",
  month: "long",
  year: "numeric",
});

/** "Standard • Kraft • No Printing" — the variant options, as shown on screen. */
function itemSpecs(item: LookupOrderItem): string | null {
  const options: Record<string, string> = {};
  for (const o of item.variant?.options ?? []) {
    if (o?.option?.title && o?.value) options[o.option.title] = o.value;
  }
  const specs = [options["Size"], options["Material"], options["Printing"]]
    .filter((s): s is string => Boolean(s) && s !== "—")
    .join(" • ");
  return specs || item.variant_title || null;
}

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
    // Mirror the fields the GET lookup (and therefore the on-screen invoice)
    // reads, so the emailed figures can't drift from the dialog's.
    "item_total",
    "shipping_total",
    "tax_total",
    "discount_total",
    "total",
    "items.title",
    "items.product_title",
    "items.product_handle",
    "items.variant_title",
    "items.unit_price",
    "items.thumbnail",
    ...ORDER_ITEM_DETAIL_FIELDS,
    "items.variant.options.value",
    "items.variant.options.option.title",
    "shipping_address.first_name",
    "shipping_address.last_name",
    "shipping_address.address_1",
    "shipping_address.address_2",
    "shipping_address.city",
    "shipping_address.province",
    "shipping_address.postal_code",
    "shipping_address.country_code",
    "shipping_address.phone",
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
  const billToAddress =
    [addr?.address_1, addr?.address_2, addr?.city, addr?.province]
      .filter(Boolean)
      .join(", ") || null;

  const formattedNumber = formatOrderNumber(
    order.display_id,
    order.created_at,
    order.id
  );

  // EVERY line is invoiced, service/fee lines included — otherwise the line
  // amounts wouldn't sum to the Subtotal on a document the customer may file
  // for tax. (The tracking page's "Product Information" card still hides fee
  // lines; that card describes goods, this document describes charges.)
  const items: InvoiceItemLine[] = (order.items ?? []).map((i) => ({
    title: i.product_title || i.title || "Item",
    specs:
      i.product_handle === "print-setup"
        ? "One-time printing setup fee"
        : itemSpecs(i),
    quantity: orderItemQuantity(i),
    unit_price: orderItemUnitPrice(i),
    thumbnail: i.thumbnail || null,
  }));

  // Itemise by the CONFIGURED split, not the statutory default — the
  // storefront's invoice dialog reads the same value off /store/order-lookup,
  // so the emailed and on-screen invoices for one order cannot disagree.
  const levies = await getConfiguredLevies(
    req.scope.resolve("query") as {
      graph: (cfg: Record<string, unknown>) => Promise<{ data: unknown[] }>
    }
  );
  const breakdown = invoiceBreakdown(
    {
      itemTotal: Number(order.item_total ?? 0),
      shippingTotal: Number(order.shipping_total ?? 0),
      taxTotal: Number(order.tax_total ?? 0),
      discountTotal: Number(order.discount_total ?? 0),
      total: Number(order.total ?? 0),
    },
    levies
  );

  const trackUrl = buildTrackUrl(order.id!);
  const invoiceUrl = buildInvoiceUrl(order.id!);
  const qrPng = await invoiceQrPng(invoiceUrl);
  if (!qrPng) {
    // Degrades to a plain link in the template — worth knowing about, not
    // worth failing the send.
    logger.warn?.(
      `[order-lookup-email] QR generation failed for ${formattedNumber}`
    );
  }

  const result = await emailSvc.sendOrderInvoice({
    to: order.email!,
    order_number: formattedNumber,
    invoice_date: order.created_at
      ? invoiceDateFmt.format(new Date(order.created_at))
      : "",
    bill_to: {
      name: customerName,
      email: order.email!,
      phone: addr?.phone || null,
      address: billToAddress,
    },
    items,
    breakdown,
    currency_code: order.currency_code || "ghs",
    track_url: trackUrl,
    invoice_url: invoiceUrl,
    qr_png: qrPng,
  });

  if (!result.sent) {
    return res.status(503).json({
      message:
        "We couldn't send the invoice email right now. Please try again later.",
    });
  }

  return res.json({ sent: true });
}
