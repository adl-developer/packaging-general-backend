import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { MedusaError } from "@medusajs/framework/utils";
import { OrderLookupSchema } from "./middlewares";

/**
 * GET /store/order-lookup?order_number=PG-123&email=foo@bar.com
 *
 * Public guest order tracking. Looks an order up by its display id (the digits
 * in the "PG-…" number) and only returns it if the supplied email matches the
 * order's email. Any miss — bad number, unknown order, or wrong email — returns
 * the SAME 404 so order numbers can't be enumerated.
 */

type OrderItem = {
  title?: string;
  product_title?: string;
  quantity?: number;
  unit_price?: number;
  total?: number;
};

type OrderRow = {
  display_id?: number;
  email?: string;
  created_at?: string | Date;
  status?: string;
  fulfillment_status?: string;
  payment_status?: string;
  currency_code?: string;
  total?: number;
  item_total?: number;
  tax_total?: number;
  shipping_total?: number;
  discount_total?: number;
  items?: OrderItem[];
  shipping_address?: {
    first_name?: string;
    last_name?: string;
    address_1?: string;
    city?: string;
    phone?: string;
    metadata?: Record<string, unknown> | null;
  } | null;
};

/** 0=Received, 1=In Production, 2=Ready for Delivery, 3=Delivered. */
function currentStep(order: OrderRow): number {
  const f = order.fulfillment_status ?? "";
  if (f === "delivered" || f === "partially_delivered") return 3;
  if (f === "shipped" || f === "partially_shipped") return 2;
  if (f === "fulfilled" || f === "partially_fulfilled") return 1;
  return 0;
}

const NOT_FOUND_MESSAGE =
  "We couldn't find an order matching that number and email. Please double-check both and try again.";

export async function GET(
  req: MedusaRequest<OrderLookupSchema>,
  res: MedusaResponse
) {
  const { order_number, email } = req.validatedQuery as OrderLookupSchema;

  const digits = order_number.replace(/\D/g, "");
  if (!digits) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, NOT_FOUND_MESSAGE);
  }
  const displayId = parseInt(digits, 10);

  const query = req.scope.resolve("query");
  const { data } = await query.graph({
    entity: "order",
    // display_id is a numeric column; the generated graph type widens it to
    // string, so bridge the type here while passing the number at runtime.
    filters: { display_id: displayId as unknown as string },
    fields: [
      "display_id",
      "email",
      "created_at",
      "status",
      "fulfillment_status",
      "payment_status",
      "currency_code",
      "total",
      "item_total",
      "tax_total",
      "shipping_total",
      "discount_total",
      "items.title",
      "items.product_title",
      "items.quantity",
      "items.unit_price",
      "items.total",
      "shipping_address.first_name",
      "shipping_address.last_name",
      "shipping_address.address_1",
      "shipping_address.city",
      "shipping_address.phone",
      "shipping_address.metadata",
    ],
  });

  const order = data?.[0] as unknown as OrderRow | undefined;

  // Generic 404 on any miss — including a wrong email — so existence of an
  // order number is never revealed.
  if (
    !order ||
    !order.email ||
    order.email.trim().toLowerCase() !== email.trim().toLowerCase()
  ) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, NOT_FOUND_MESSAGE);
  }

  const addr = order.shipping_address;
  const fullName =
    [addr?.first_name, addr?.last_name].filter(Boolean).join(" ") || "";
  const address =
    [addr?.address_1, addr?.city].filter(Boolean).join(", ") || "";

  return res.json({
    order: {
      number: `PG-${order.display_id}`,
      display_id: order.display_id,
      placed_on: order.created_at,
      status: order.status,
      fulfillment_status: order.fulfillment_status ?? null,
      payment_status: order.payment_status ?? null,
      current_step: currentStep(order),
      currency_code: order.currency_code,
      customer: {
        name: fullName,
        phone: addr?.phone ?? "",
        email: order.email,
      },
      address,
      delivery_instructions:
        (addr?.metadata?.instructions as string | undefined) ?? "",
      items: (order.items ?? []).map((i) => ({
        title: i.product_title ?? i.title ?? "Item",
        quantity: i.quantity ?? 0,
        unit_price: i.unit_price ?? 0,
        total: i.total ?? 0,
      })),
      totals: {
        item_total: order.item_total ?? 0,
        tax_total: order.tax_total ?? 0,
        shipping_total: order.shipping_total ?? 0,
        discount_total: order.discount_total ?? 0,
        total: order.total ?? 0,
      },
    },
  });
}
