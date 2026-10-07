import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ORDER_OPS_MODULE } from "../../../../../modules/order-ops"
import type OrderOpsModuleService from "../../../../../modules/order-ops/service"
import { formatOrderNumber } from "../../../../../utils/order-number"
import {
  checkoutDetailsOf,
  codeInput,
  ensureCustomerCodes,
} from "../../customers/codes"
import { fulfillmentMethodOf } from "../../../../../utils/pickup"
import {
  listPickupOptionIds,
  loadPickupPoint,
} from "../../../../../utils/pickup-options"
import {
  ORDER_ITEM_DETAIL_FIELDS,
  ORDER_ITEM_WEIGHT_FIELDS,
  orderItemQuantity,
  orderItemUnitPrice,
} from "../../../../../utils/order-items"
import {
  isServiceLine,
  mapPayment,
  orderWeight,
  resolveCustomization,
  resolveOrderTotal,
} from "./order-detail"
import { describeProgress } from "../../../../../modules/yango-delivery/claim-progress"
import { readCheckoutDelivery } from "../../../../../modules/yango-delivery/checkout-class"
import { chargeBreakdownFromTotals } from "../../../../../utils/charge-breakdown"
import { getConfiguredLevies } from "../../../../../utils/levy-config"
import { orderPlatformFeeTotal } from "../../../../../utils/platform-fee-config"
import { promoCodesOf } from "../../../../../utils/order-promo-codes"

const num = (v: unknown): number => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? n : 0
}

/**
 * Everything the Order Detail dialog renders, in ONE call: the order, its
 * items with resolved customization, addresses, shipping, payment, totals,
 * fulfilment, customer, plus order-ops assignment/activity.
 *
 * `pg/orders/:id/ops` returns only assignment + activities; this is the full
 * picture that dialog needs.
 */
export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const orderOps = req.scope.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)

  const {
    data: [order],
  } = await query.graph({
    entity: "order",
    filters: { id: req.params.id },
    fields: [
      "id",
      "display_id",
      "custom_display_id",
      "status",
      "email",
      "currency_code",
      "created_at",
      "updated_at",
      "canceled_at",
      "is_draft_order",
      "metadata",
      "region_id",
      "sales_channel_id",
      "customer_id",
      "customer.id",
      "customer.first_name",
      "customer.last_name",
      "customer.email",
      "customer.phone",
      "customer.has_account",
      "customer.company_name",
      "shipping_address.*",
      "billing_address.*",
      "shipping_methods.id",
      "shipping_methods.name",
      "shipping_methods.amount",
      // ⚠ Load-bearing for every total below: Medusa's totals decorator reads
      // `is_tax_inclusive ?? false` off the LOADED rows, so an unselected
      // flag re-taxes a tax-inclusive line (PG-2026-027).
      "shipping_methods.is_tax_inclusive",
      "items.is_tax_inclusive",
      // Delivery vs pickup (self-pickup, 2026-09-22) — from the charged option.
      "shipping_methods.shipping_option_id",
      // The Yango class checkout priced with (checkout-class.ts) — the
      // Delivery Setup hint.
      "shipping_methods.data",
      "items.id",
      // Service-line detection (platform fee) — see isServiceLine().
      "items.metadata",
      "items.requires_shipping",
      "items.title",
      "items.product_title",
      "items.variant_title",
      "items.variant_sku",
      "items.unit_price",
      "items.thumbnail",
      "items.variant_id",
      "items.variant.id",
      "items.variant.options.value",
      "items.variant.options.option.title",
      "items.tax_lines.description",
      "items.tax_lines.rate",
      "items.tax_lines.code",
      "items.adjustments.amount",
      "items.adjustments.code",
      ...ORDER_ITEM_DETAIL_FIELDS,
      // Unit weights → `weight` on the response (Delivery Setup dialog).
      ...ORDER_ITEM_WEIGHT_FIELDS,
      // Order-level totals (spec §Totals: subtotal, shipping, tax, discounts,
      // order total). NOT the same data as `summary.totals` below.
      "subtotal",
      "discount_total",
      "shipping_total",
      "tax_total",
      "total",
      // Before-tax figures for the charge breakdown (utils/charge-breakdown.ts).
      "item_subtotal",
      "shipping_subtotal",
      "discount_subtotal",
      // ⚠ `Order.summary` is a HasMany relation at the raw query.graph level
      // (see @medusajs/order's order.d.ts + transform-order.js, which itself
      // does `summary?.[0]?.totals` before flattening it for module-service
      // callers). A raw query.graph call never runs that transform, so this
      // comes back as an ARRAY — index [0] below, don't treat it as an object.
      "summary.totals",
      "payment_collections.id",
      "payment_collections.status",
      "payment_collections.amount",
      "payment_collections.authorized_amount",
      "payment_collections.captured_amount",
      "payment_collections.refunded_amount",
      "payment_collections.payments.id",
      "payment_collections.payments.provider_id",
      "payment_collections.payments.amount",
      "payment_collections.payments.captured_at",
      "payment_collections.payments.canceled_at",
      "payment_collections.payments.data",
      "fulfillments.id",
      "fulfillments.packed_at",
      "fulfillments.shipped_at",
      "fulfillments.delivered_at",
      "fulfillments.canceled_at",
    ],
  })

  if (!order) {
    res.status(404).json({ message: "Order not found" })
    return
  }

  const [assignment, activities, pickupIds] = await Promise.all([
    orderOps.ensureAssignment(order.id),
    orderOps.listOrderActivities(
      { order_id: order.id },
      { take: 200, order: { created_at: "DESC" } }
    ),
    listPickupOptionIds(query),
  ])
  const levies = await getConfiguredLevies(query as any)
  const fulfillmentMethod = fulfillmentMethodOf(
    order.shipping_methods,
    pickupIds,
    (order.metadata as Record<string, unknown> | null)?.fulfillment_method
  )
  // Where the customer collects from — shown in the portal's pickup section.
  const pickupPoint =
    fulfillmentMethod === "pickup" ? await loadPickupPoint(query) : null

  // The completed collection is the one that actually holds money; fall back
  // to the first so an authorized-but-uncaptured order still reports state.
  const collections = order.payment_collections ?? []
  const collection =
    collections.find((c: any) => c?.status === "completed") ?? collections[0] ?? null
  const payment = collection?.payments?.[0] ?? null

  const items = (order.items ?? []).map((i: any) => {
    const quantity = orderItemQuantity(i)
    const unitPrice = orderItemUnitPrice(i)
    return {
      id: i.id,
      title: i.product_title || i.title || null,
      variant_title: i.variant_title ?? null,
      sku: i.variant_sku ?? null,
      thumbnail: i.thumbnail ?? null,
      quantity,
      unit_price: unitPrice,
      line_total: unitPrice * quantity,
      // true = platform fee (service charge): render under Totals, not Items.
      is_service: isServiceLine(i),
      customization: resolveCustomization(i),
      tax_lines: (i.tax_lines ?? []).map((t: any) => ({
        description: t?.description ?? null,
        rate: Number(t?.rate ?? 0),
        code: t?.code ?? null,
      })),
      adjustments: (i.adjustments ?? []).map((a: any) => ({
        amount: Number(a?.amount ?? 0),
        code: a?.code ?? null,
      })),
    }
  })

  const fulfillments = (order.fulfillments ?? []).map((f: any) => ({
    id: f.id,
    packed_at: f.packed_at ?? null,
    shipped_at: f.shipped_at ?? null,
    delivered_at: f.delivered_at ?? null,
    canceled_at: f.canceled_at ?? null,
  }))

  // ⚠ `summary` is a HasMany at the raw graph level — see the comment above
  // the "summary.totals" field. `[0]` is the current version's row.
  const summaryTotals = (order as any).summary?.[0]?.totals ?? null

  // Admin-only Customer ID (2026-10-06), assigned on first sight like the
  // Customers screen does (see ../../customers/codes.ts).
  const customerEmail = order.customer?.email || order.email || null
  const customerCode = customerEmail
    ? (
        await ensureCustomerCodes(orderOps, [
          codeInput(
            {
              email: customerEmail,
              first_name: order.customer?.first_name,
              last_name: order.customer?.last_name,
              company: (order.customer as { company_name?: string | null } | null)
                ?.company_name,
            },
            checkoutDetailsOf(order.metadata)
          ),
        ])
      ).get(customerEmail.trim().toLowerCase()) ?? null
    : null

  res.json({
    id: order.id,
    order_number: formatOrderNumber(order),
    display_id: order.display_id,
    native_status: order.status,
    stage: assignment.stage,
    // "delivery" | "pickup" — drives which stage actions the portal offers.
    fulfillment_method: fulfillmentMethod,
    pickup_location: pickupPoint,
    created_at: order.created_at,
    updated_at: order.updated_at,
    canceled_at: order.canceled_at ?? null,
    currency_code: order.currency_code,
    email: order.email ?? null,
    is_draft_order: Boolean(order.is_draft_order),
    region_id: order.region_id ?? null,
    sales_channel_id: order.sales_channel_id ?? null,
    metadata: (order.metadata as Record<string, unknown> | null) ?? null,
    items,
    // Order weight for the scheduler (variant grams × quantity, fee excluded).
    weight: orderWeight(order.items),
    // Which Yango class checkout priced delivery with; null before
    // 2026-10-07 (not recorded) and for non-Yango methods.
    checkout_delivery: readCheckoutDelivery(order.shipping_methods as never),
    shipping_address: order.shipping_address ?? null,
    billing_address: order.billing_address ?? null,
    shipping_methods: (order.shipping_methods ?? []).map((m: any) => ({
      id: m.id,
      name: m.name,
      amount: Number(m.amount ?? 0),
    })),
    customer: order.customer
      ? {
          id: order.customer.id,
          name:
            [order.customer.first_name, order.customer.last_name]
              .filter(Boolean)
              .join(" ") || null,
          email: order.customer.email ?? null,
          phone: order.customer.phone ?? null,
          has_account: Boolean(order.customer.has_account),
          customer_code: customerCode,
        }
      : null,
    totals: {
      subtotal: num((order as any).subtotal),
      shipping_total: num((order as any).shipping_total),
      tax_total: num((order as any).tax_total),
      discount_total: num((order as any).discount_total),
      // Pre-tax fee amount, summed from the service lines, so the admin can
      // show it as its own row like VAT and delivery.
      platform_fee_total: items
        .filter((i) => i.is_service)
        .reduce((sum, i) => sum + i.line_total, 0),
      // What the customer paid — NOT Medusa's computed field (see helper).
      total: resolveOrderTotal(num((order as any).total), summaryTotals),
      paid_total: num(summaryTotals?.paid_total),
      refunded_total: num(summaryTotals?.refunded_total),
      pending_difference: num(summaryTotals?.pending_difference),
    },
    // The shared charge ladder (client, 2026-09-23) — Subtotal → Discount →
    // Delivery → Platform Fee → VAT → NHIL → GETFund → Total, before-tax
    // lines, zero lines hidden. The portal renders `rows` as-is, so it shows
    // exactly what the customer's emails and tracking page show.
    breakdown: chargeBreakdownFromTotals(
      order as any,
      {
        platformFee: orderPlatformFeeTotal(order.items as any),
        method: fulfillmentMethod,
        // This route already selects items.adjustments (amount + code).
        discountLabel: promoCodesOf(order.items as any),
      },
      levies
    ),
    payment: mapPayment(payment, collection),
    payment_collection_id: collection?.id ?? null,
    payment_id: payment?.id ?? null,
    fulfillments,
    assignment: {
      assigned_to_id: assignment.assigned_to_id ?? null,
      assigned_to_name: assignment.assigned_to_name ?? null,
      claimed_at: assignment.claimed_at ?? null,
    },
    // Delivery Setup fields (Figma 4242:7174) — same shape as the list
    // route's `delivery` block so the two payloads read identically.
    delivery: {
      delivery_class: assignment.delivery_class ?? null,
      vehicle_type: assignment.vehicle_type ?? null,
      loaders: assignment.loaders ?? null,
      pickup_date: assignment.pickup_date ?? null,
      pickup_time: assignment.pickup_time ?? null,
      delivery_time: assignment.delivery_time ?? null,
      driver_note: assignment.driver_note ?? null,
      confirmation_codes: assignment.confirmation_codes ?? false,
      scheduled_at: assignment.scheduled_at ?? null,
      yango_claim_id: assignment.yango_claim_id ?? null,
      yango_status: assignment.yango_status ?? null,
      yango_price: assignment.yango_price ?? null,
      yango_currency: assignment.yango_currency ?? null,
      yango_tracking_url: assignment.yango_tracking_url ?? null,
      yango_progress: assignment.yango_progress ?? null,
      // The banner's live line ("Kwame A. · motorcycle GR 1234-24 · heading to
      // your pickup, ETA 25 min"), worded here so the portal never re-derives it.
      yango_progress_text: assignment.yango_claim_id
        ? describeProgress(String(assignment.yango_status ?? "accepted"), (assignment.yango_progress as never) ?? null)
        : null,
      booked_at: assignment.booked_at ?? null,
    },
    activities: activities.map((a: any) => ({
      id: a.id,
      type: a.type,
      actor_name: a.actor_name ?? "Admin",
      detail: a.detail ?? null,
      created_at: a.created_at,
    })),
  })
}
