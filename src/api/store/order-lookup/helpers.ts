import { MedusaRequest } from "@medusajs/framework/http";
import { MedusaError } from "@medusajs/framework/utils";
import {
  parseLegacyOrderNumber,
  parseOrderCode,
} from "../../../utils/order-number";

/**
 * Shared bits for the guest order-lookup routes (GET lookup + POST email).
 * Both require order_number AND email; any miss returns the SAME generic 404
 * so order numbers can't be enumerated.
 */

export const NOT_FOUND_MESSAGE =
  "We couldn't find an order matching that number and email. Please double-check both and try again.";

export type LookupOrderItem = {
  title?: string;
  product_title?: string;
  product_handle?: string;
  variant_title?: string;
  quantity?: number;
  unit_price?: number;
  total?: number;
  thumbnail?: string;
  metadata?: Record<string, unknown> | null;
  /** OrderItem detail — where Medusa v2 keeps the per-order quantity and the
   *  version-specific unit_price. See utils/order-items.ts. */
  detail?: { quantity?: number | null; unit_price?: number | null } | null;
  variant?: {
    options?: {
      value?: string | null;
      option?: { title?: string | null } | null;
    }[];
  } | null;
};

export type LookupOrderFulfillment = {
  id?: string;
  provider_id?: string;
  shipped_at?: string | Date | null;
  delivered_at?: string | Date | null;
  canceled_at?: string | Date | null;
  data?: Record<string, unknown> | null;
};

export type LookupOrderRow = {
  id?: string;
  display_id?: number;
  email?: string;
  customer_id?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string | Date;
  status?: string;
  fulfillment_status?: string;
  payment_status?: string;
  currency_code?: string;
  total?: number;
  subtotal?: number;
  shipping_subtotal?: number;
  item_total?: number;
  tax_total?: number;
  shipping_total?: number;
  discount_total?: number;
  item_subtotal?: number;
  discount_subtotal?: number;
  items?: LookupOrderItem[];
  fulfillments?: LookupOrderFulfillment[];
  /** Delivery vs pickup (self-pickup, 2026-09-22) — the charged option. */
  shipping_methods?:
    | { shipping_option_id?: string | null; name?: string | null }[]
    | null;
  shipping_address?: {
    first_name?: string;
    last_name?: string;
    address_1?: string;
    address_2?: string;
    city?: string;
    province?: string;
    postal_code?: string;
    country_code?: string;
    phone?: string;
    metadata?: Record<string, unknown> | null;
  } | null;
};

/**
 * Find an order via a verified opaque tracking token (the token's HMAC was
 * already checked — the id it carries IS the proof). Throws the same generic
 * NOT_FOUND as the number+email path so the two shapes are indistinguishable.
 */
export async function findOrderByIdForLookup(
  scope: MedusaRequest["scope"],
  orderId: string,
  fields: string[]
): Promise<LookupOrderRow> {
  const query = scope.resolve("query");
  const { data } = await query.graph({
    entity: "order",
    filters: { id: orderId },
    fields,
  });
  const order = data?.[0] as unknown as LookupOrderRow | undefined;
  if (!order || !order.email) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, NOT_FOUND_MESSAGE);
  }
  return order;
}

/**
 * Find an order by its numeric display id when a verified SHORT tracking
 * token vouches for it (the token's HMAC is the credential — see
 * utils/order-tracking-token.ts). Same generic NOT_FOUND as every other path.
 */
export async function findOrderByDisplayIdForLookup(
  scope: MedusaRequest["scope"],
  displayId: number,
  fields: string[]
): Promise<LookupOrderRow> {
  const query = scope.resolve("query");
  const { data } = await query.graph({
    entity: "order",
    filters: { display_id: displayId as unknown as string },
    fields,
  });
  const order = data?.[0] as unknown as LookupOrderRow | undefined;
  if (!order || !order.email) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, NOT_FOUND_MESSAGE);
  }
  return order;
}

/**
 * Find an order by its number, verifying the email matches. Throws the
 * generic NOT_FOUND MedusaError on any miss (bad number, unknown order, wrong
 * email).
 *
 * Two number shapes (2026-10-06): the current "PG-ORD-7K2M9Q" code (matched
 * on `custom_display_id`), and the "PG-2026-019" form every order was sent
 * under before then (matched on its display_id), so old emails and SMS keep
 * working. The code is tried FIRST: it contains digits a legacy parse would
 * misread as a display_id.
 */
export async function findOrderForLookup(
  scope: MedusaRequest["scope"],
  orderNumber: string,
  email: string,
  fields: string[]
): Promise<LookupOrderRow> {
  const code = parseOrderCode(orderNumber);
  // "PG-2026-019" → 19 (last digit group; the year group is ignored).
  // Also accepts legacy "PG-19" and bare "19".
  const displayId = code ? null : parseLegacyOrderNumber(orderNumber);
  if (!code && displayId == null) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, NOT_FOUND_MESSAGE);
  }

  const query = scope.resolve("query");
  const { data } = await query.graph({
    entity: "order",
    // display_id is a numeric column; the generated graph type widens it to
    // string, so bridge the type here while passing the number at runtime.
    filters: code
      ? { custom_display_id: code }
      : { display_id: displayId as unknown as string },
    fields,
  });

  const order = data?.[0] as unknown as LookupOrderRow | undefined;

  if (
    !order ||
    !order.email ||
    order.email.trim().toLowerCase() !== email.trim().toLowerCase()
  ) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, NOT_FOUND_MESSAGE);
  }

  return order;
}
