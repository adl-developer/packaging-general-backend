import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { MedusaError } from "@medusajs/framework/utils";
import { OrderLookupSchema } from "./middlewares";
import {
  findOrderByDisplayIdForLookup,
  findOrderByIdForLookup,
  findOrderForLookup,
  LookupOrderRow,
  NOT_FOUND_MESSAGE,
} from "./helpers";
import {
  buildInvoiceUrl,
  buildTrackUrl,
  verifyTrackingToken,
} from "../../../utils/order-tracking-token";
import { formatOrderNumber } from "../../../utils/order-number";
import { storefrontUrlFrom } from "../../../utils/frontend-url";
import { getConfiguredLevies } from "../../../utils/levy-config";
import {
  ORDER_ITEM_DETAIL_FIELDS,
  orderItemQuantity,
  orderItemUnitPrice,
} from "../../../utils/order-items";
import {
  isPlatformFeeLine,
  orderPlatformFeeTotal,
} from "../../../utils/platform-fee-config";
import {
  fulfillmentMethodOf,
  type FulfillmentMethod,
  type PickupPoint,
} from "../../../utils/pickup";
import {
  listPickupOptionIds,
  loadPickupPoint,
  type GraphQuery,
} from "../../../utils/pickup-options";
import { ORDER_OPS_MODULE } from "../../../modules/order-ops";
import { currentStepFor } from "./current-step";
import type OrderOpsModuleService from "../../../modules/order-ops/service";
import {
  trackingPageCourier,
  type TrackingPageCourier,
} from "../../../modules/yango-delivery/courier-details";
import { chargeBreakdownFromTotals } from "../../../utils/charge-breakdown";
import { loadOrderPromoCodes } from "../../../utils/order-promo-codes";

/**
 * GET /store/order-lookup?t=<token>
 * GET /store/order-lookup?order_number=PG-123&email=foo@bar.com
 *
 * Public guest order tracking. Either an opaque HMAC tracking token (emailed/
 * SMS links — no PII in the URL) or the manual order-number + matching-email
 * pair. Any miss — bad token, bad number, unknown order, or wrong email —
 * returns the SAME 404 so orders can't be enumerated. Rate-limited per IP
 * (see middlewares.ts).
 */

export async function GET(
  req: MedusaRequest<OrderLookupSchema>,
  res: MedusaResponse
) {
  const { t, order_number, email } = req.validatedQuery as OrderLookupSchema;

  const query = req.scope.resolve("query") as {
    graph: (cfg: Record<string, unknown>) => Promise<{ data: unknown[] }>
  };
  const levies = await getConfiguredLevies(query);

  const fields = [
    "id",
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
    // Before-tax figures for the charge breakdown (utils/charge-breakdown.ts).
    "item_subtotal",
    "shipping_subtotal",
    "discount_subtotal",
    "items.title",
    "items.product_title",
    "items.product_handle",
    "items.variant_title",
    "items.unit_price",
    "items.total",
    // ⚠ Load-bearing for every total above: Medusa's decorator reads
    // `item.is_tax_inclusive ?? false` off the LOADED row, so an unselected
    // flag re-taxes tax-inclusive lines (PG-2026-027 read 837.36 vs 710.16 paid).
    "items.is_tax_inclusive",
    "items.metadata",
    ...ORDER_ITEM_DETAIL_FIELDS,
    "items.variant.options.value",
    "items.variant.options.option.title",
    "shipping_address.first_name",
    "shipping_address.last_name",
    "shipping_address.address_1",
    "shipping_address.city",
    "shipping_address.phone",
    "shipping_address.metadata",
    "fulfillments.id",
    "fulfillments.provider_id",
    "fulfillments.shipped_at",
    "fulfillments.delivered_at",
    "fulfillments.canceled_at",
    "fulfillments.data",
    "shipping_methods.shipping_option_id",
    // ⚠ Selecting ANY shipping_methods field loads the relation with only the
    // selected columns, and Medusa's totals decorator prices delivery off the
    // loaded `amount` — without these two, delivery reads as 0 in every total
    // (the PG-2026-027 lesson from order-placed-email.ts).
    "shipping_methods.amount",
    "shipping_methods.is_tax_inclusive",
    // Only the fulfillment_method hint is read — never returned to the caller.
    "metadata",
  ];

  let order: LookupOrderRow;
  if (t) {
    // Token path — the HMAC check is the credential; a forged/garbled token
    // gets the same 404 as a wrong email so the shapes are indistinguishable.
    // Short tokens (`/t/24.…`, 2026-09-17) identify the order by display id;
    // legacy ones by internal id. Both stay valid.
    const verified = verifyTrackingToken(t);
    if (!verified) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, NOT_FOUND_MESSAGE);
    }
    order =
      verified.kind === "display_id"
        ? await findOrderByDisplayIdForLookup(req.scope, verified.displayId, fields)
        : await findOrderByIdForLookup(req.scope, verified.orderId, fields);
  } else if (order_number && email) {
    order = await findOrderForLookup(req.scope, order_number, email, fields);
  } else {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, NOT_FOUND_MESSAGE);
  }

  const graph = query as unknown as GraphQuery;
  const method = fulfillmentMethodOf(
    order.shipping_methods,
    await listPickupOptionIds(graph),
    order.metadata?.fulfillment_method
  );
  let opsStage: string | null = null;
  let pickupLocation: PickupPoint | null = null;
  let courier: TrackingPageCourier | null = null;
  if (order.id) {
    const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE);
    const [[assignment], point] = await Promise.all([
      orderOps.listOrderAssignments({ order_id: order.id }, { take: 1 }),
      method === "pickup" ? loadPickupPoint(graph) : Promise.resolve(null),
    ]);
    if (method === "pickup") {
      opsStage = (assignment?.stage as string | undefined) ?? null;
      pickupLocation = point;
    } else {
      // The Yango courier + live link, only while it is on its way
      // (courier-details.ts).
      courier = trackingPageCourier(assignment as Parameters<typeof trackingPageCourier>[0]);
    }
  }

  const addr = order.shipping_address;
  const fullName =
    [addr?.first_name, addr?.last_name].filter(Boolean).join(" ") || "";
  // Pickup orders: the address IS the pickup point — use its customer line
  // (no "…Accra, Ghana, Accra" repeat).
  const address =
    (method === "pickup" && pickupLocation?.display) ||
    [addr?.address_1, addr?.city].filter(Boolean).join(", ") ||
    "";

  // Pick the most-recent in-flight fulfillment for the carrier-tracking block.
  // Cancelled fulfillments aren't useful for tracking; if every fulfillment is
  // cancelled we fall back to showing nothing.
  const carrier = pickActiveFulfillment(order.fulfillments ?? []);
  const carrierData = (carrier?.data ?? {}) as Record<string, unknown>;

  return res.json({
    order: {
      number: formatOrderNumber(order.display_id, order.created_at, order.id),
      display_id: order.display_id,
      placed_on: order.created_at,
      // Signed, PII-free links the storefront can't mint itself — the invoice
      // dialog encodes `invoice_url` in its QR so a scan reopens this invoice.
      // Safe to return: the caller already proved they hold the credentials.
      track_url: order.id ? buildTrackUrl(order.id, order.display_id, storefrontUrlFrom(order.metadata)) : null,
      invoice_url: order.id ? buildInvoiceUrl(order.id, order.display_id, storefrontUrlFrom(order.metadata)) : null,
      status: order.status,
      fulfillment_status: order.fulfillment_status ?? null,
      payment_status: order.payment_status ?? null,
      current_step: currentStepFor(order.fulfillments, method, opsStage),
      // "delivery" | "pickup". For pickup, `address` below is the pickup
      // point and `pickup_location` adds the number to call + map link.
      fulfillment_method: method,
      pickup_location: pickupLocation,
      currency_code: order.currency_code,
      customer: {
        name: fullName,
        phone: addr?.phone ?? "",
        email: order.email,
      },
      address,
      delivery_instructions:
        (addr?.metadata?.instructions as string | undefined) ?? "",
      items: (order.items ?? []).map((i) => {
        // Variant option values (Size / Material / Printing) so the tracking
        // page can show the real configuration, not placeholders.
        const options: Record<string, string> = {};
        for (const o of i.variant?.options ?? []) {
          if (o?.option?.title && o?.value) {
            options[o.option.title] = o.value;
          }
        }
        const quantity = orderItemQuantity(i);
        const unitPrice = orderItemUnitPrice(i);
        return {
          title: i.product_title ?? i.title ?? "Item",
          variant_title: i.variant_title ?? null,
          quantity,
          unit_price: unitPrice,
          total: i.total ?? quantity * unitPrice,
          options,
          notes: (i.metadata?.notes as string | undefined) ?? null,
          // The one-time printing setup fee lives on a hidden service product
          // (seed-ghana.ts, handle "print-setup") — flag it so the UI doesn't
          // present the fee line as the ordered product.
          is_service: i.product_handle === "print-setup",
          // The platform fee is ALSO a line here, for the same Medusa reason,
          // but it is rendered as a charge row rather than a line — flagged so
          // the storefront can drop it from the goods list without matching on
          // a title an operator could rename.
          is_platform_fee: isPlatformFeeLine(i),
        };
      }),
      totals: {
        item_total: order.item_total ?? 0,
        tax_total: order.tax_total ?? 0,
        shipping_total: order.shipping_total ?? 0,
        discount_total: order.discount_total ?? 0,
        total: order.total ?? 0,
        // ⚠ Part of `item_total`, not additional to it — the fee is a line
        // item because Medusa has no other way to charge one. The storefront
        // subtracts it to get the goods subtotal; adding the two would
        // double-count it. 0 on every order placed before the fee existed.
        platform_fee_total: orderPlatformFeeTotal(order.items),
      },
      // The whole charge ladder, ready to render (client, 2026-09-23):
      // Subtotal → Discount → Delivery → Platform Fee → VAT → NHIL →
      // GETFund → Total, before-tax lines, zero lines hidden. The tracking
      // page and receipt dialog render `breakdown.rows` as-is, so they match
      // the emails and the admin to the pesewa.
      breakdown: chargeBreakdownFromTotals(
        order,
        {
          platformFee: orderPlatformFeeTotal(order.items),
          method,
          discountLabel: order.id ? await loadOrderPromoCodes(graph, order.id) : null,
        },
        levies
      ),
      // The configured VAT/NHIL/GETFund split, so the storefront's invoice
      // dialog itemises the SAME way the emailed invoice does. It used to
      // hard-code 15/2.5/2.5; once the split became editable from the admin
      // portal, a hard-coded copy would silently disagree with the email for
      // the same order. See `utils/levy-config.ts`.
      levies,
      carrier: carrier
        ? {
            provider_id: carrier.provider_id ?? null,
            // Yango (and any other provider that stores its tracking URL on
            // fulfillment.data.tracking_url) surfaces here automatically.
            tracking_url:
              (carrierData.tracking_url as string | null | undefined) ?? null,
            status_code:
              (carrierData.last_status as string | undefined) ?? null,
            status_label: humanizeStatus(
              carrierData.last_status as string | undefined
            ),
            scheduled_for:
              (carrierData.scheduled_for as string | null | undefined) ?? null,
          }
        : null,
      // { name, vehicle, phone, ext, tracking_url } | null — Yango courier
      // after pickup. Older storefronts ignore the field.
      courier,
    },
  });
}

function pickActiveFulfillment(
  fulfillments: NonNullable<LookupOrderRow["fulfillments"]>
): NonNullable<LookupOrderRow["fulfillments"]>[number] | null {
  const live = fulfillments.filter((f) => !f.canceled_at)
  if (!live.length) return null
  // Prefer the most recently delivered/shipped, otherwise the first live one.
  return (
    live.find((f) => f.delivered_at) ??
    live.find((f) => f.shipped_at) ??
    live[0]
  )
}

/** Humanize Yango (or any provider's) status codes into a customer-friendly
 *  label. Unknown codes pass through with hyphens turned to spaces. */
function humanizeStatus(code: string | undefined): string | null {
  if (!code) return null;
  const map: Record<string, string> = {
    new: "Order received",
    estimating: "Calculating delivery",
    ready_for_approval: "Awaiting dispatch",
    accepted: "Pickup scheduled",
    performer_lookup: "Finding a courier",
    performer_draft: "Finding a courier",
    performer_found: "Courier on the way to pickup",
    pickup_arrived: "Courier at warehouse",
    ready_for_pickup_confirmation: "Courier at warehouse",
    pickuped: "Out for delivery",
    delivery_arrived: "Arrived at your address",
    ready_for_delivery_confirmation: "Arrived at your address",
    delivered: "Delivered",
    delivered_finish: "Delivered",
    cancelled: "Cancelled",
    cancelled_by_taxi: "Cancelled by courier",
    failed: "Delivery failed",
    performer_not_found: "No courier available",
  };
  return map[code] ?? code.replace(/_/g, " ");
}
