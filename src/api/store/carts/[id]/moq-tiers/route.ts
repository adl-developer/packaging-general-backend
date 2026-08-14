import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { updateLineItemInCartWorkflow } from "@medusajs/medusa/core-flows";
import {
  MOQ_TIERED_LINE_FLAG,
  parseMoqTiers,
  planTierRepricing,
  type MoqTier,
  type TierableLine,
} from "../../../../../utils/moq-tiers";

/**
 * POST /store/carts/:id/moq-tiers — bring each goods line's unit price into
 * agreement with its product's MOQ tiers (`metadata.tiers`).
 *
 * The platform-fee route's sibling, same posture throughout: idempotent,
 * `changed` flag so callers re-fetch only when something moved, and the money
 * guarantee is the CALL SITE — the storefront runs this inside `getCart()`,
 * which `initiatePaystack` calls before `initiatePaymentSession` fixes the
 * charge. There is deliberately no completion guard here either (see the
 * platform-fee route header for why under-collecting beats failing after the
 * customer paid).
 *
 * ⚠ ORDER MATTERS RELATIVE TO THE PLATFORM FEE. The fee's base is
 * `unit_price × quantity` over goods lines, so the storefront must run THIS
 * sync first and the fee sync after — the fee route recomputes from whatever
 * prices it finds, so running it second always leaves it consistent.
 *
 * ⚠ Base prices are read from the variant's flat GHS price (`price_set`), the
 * same source `product-form.ts` round-trips — NOT from the line, which may
 * already carry a tier price. This store is single-region flat-GHS with no
 * price lists, which is what makes that read equal to Medusa's own calculated
 * price; if price lists ever arrive, this must switch to a calculated-price
 * query.
 *
 * Setting `unit_price` marks the line `is_custom_price`, which is what stops
 * Medusa's own repricing pass from undoing it. Lines are flagged
 * `pg_moq_tiered` so a product whose tiers are later REMOVED gets its cart
 * lines walked back to base — unflagged lines are never touched.
 */

type CartItemLine = TierableLine & { quantity?: number | string | null };

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const cartId = req.params.id;
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);

  const { data: carts } = await query.graph({
    entity: "cart",
    fields: [
      "id",
      "completed_at",
      "items.id",
      "items.variant_id",
      "items.product_id",
      "items.quantity",
      "items.unit_price",
      "items.metadata",
    ],
    filters: { id: cartId },
  });

  const cart = carts[0] as
    | {
        id: string;
        completed_at?: string | null;
        items?: CartItemLine[] | null;
      }
    | undefined;

  if (!cart) {
    return res.status(404).json({ message: "Cart not found." });
  }

  // A completed cart is an order; its lines record what was actually charged.
  if (cart.completed_at) {
    return res.json({ moq_tiers: { changed: false } });
  }

  const items = (cart.items ?? []).filter((i) => i.variant_id && i.product_id);
  if (!items.length) {
    return res.json({ moq_tiers: { changed: false } });
  }

  const productIds = [...new Set(items.map((i) => i.product_id as string))];
  const variantIds = [...new Set(items.map((i) => i.variant_id as string))];

  const [{ data: products }, { data: variants }] = await Promise.all([
    query.graph({
      entity: "product",
      fields: ["id", "metadata"],
      filters: { id: productIds },
    }),
    query.graph({
      entity: "variant",
      fields: ["id", "price_set.prices.amount", "price_set.prices.currency_code"],
      filters: { id: variantIds },
    }),
  ]);

  const tiersByProduct = new Map<string, MoqTier[]>(
    (products as { id: string; metadata?: Record<string, unknown> | null }[]).map(
      (p) => [p.id, parseMoqTiers(p.metadata?.tiers)]
    )
  );

  const basePriceByVariant = new Map<string, number>();
  for (const v of variants as {
    id: string;
    price_set?: {
      prices?: { currency_code?: string | null; amount?: number | null }[] | null;
    } | null;
  }[]) {
    const prices = v.price_set?.prices ?? [];
    const ghs = prices.find((p) => p?.currency_code === "ghs") ?? prices[0];
    const amount = Number(ghs?.amount);
    // A variant with no resolvable price is left OUT of the map, which makes
    // the planner skip its line — fail toward the price already charged.
    if (Number.isFinite(amount) && amount > 0) {
      basePriceByVariant.set(v.id, amount);
    }
  }

  const plan = planTierRepricing(items, tiersByProduct, basePriceByVariant);

  // Sequential on purpose: Medusa locks the cart per mutation, so parallel
  // updates would just contend (see the storefront's drainQty for the same
  // rule).
  for (const update of plan) {
    const line = items.find((i) => i.id === update.itemId);
    await updateLineItemInCartWorkflow(req.scope).run({
      input: {
        cart_id: cart.id,
        item_id: update.itemId,
        update: {
          unit_price: update.unitPrice,
          // The FULL metadata object, not a patch — whatever the merge
          // semantics, the line's own keys (`notes`) must survive.
          metadata: {
            ...(line?.metadata ?? {}),
            [MOQ_TIERED_LINE_FLAG]: update.tiered,
          },
        },
      },
    });
  }

  return res.json({ moq_tiers: { changed: plan.length > 0 } });
}
