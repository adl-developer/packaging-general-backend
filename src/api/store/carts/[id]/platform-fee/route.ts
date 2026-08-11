import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  addToCartWorkflow,
  deleteLineItemsWorkflow,
  updateLineItemInCartWorkflow,
} from "@medusajs/medusa/core-flows";
import {
  PLATFORM_FEE_ITEM_FLAG,
  PLATFORM_FEE_TITLE,
  computePlatformFee,
  isPlatformFeeLine,
  platformFeeBase,
} from "../../../../admin/pg/settings/platform-fee";
import { getPlatformFee } from "../../../../../utils/platform-fee-config";

/**
 * POST /store/carts/:id/platform-fee — bring the cart's platform-fee line into
 * agreement with the configured fee.
 *
 * ⚠ WHY THIS EXISTS AT ALL. Medusa has no order-level fee. The only thing it
 * charges besides tax and shipping is a line item, so the platform fee IS a
 * line item — priced by us, flagged in its own metadata, and re-derived from
 * scratch on every call. This route is idempotent: call it ten times and the
 * cart ends up with exactly one fee line at the right amount, or none.
 *
 * ⚠⚠ THE MONEY GUARANTEE IS THE CALL SITE, NOT THIS ROUTE. Paystack is handed
 * an amount when the payment session is INITIATED, and nothing after that can
 * change what the customer is charged. So the storefront calls this
 * immediately before `initiatePaymentSession` (see `lib/actions/checkout.ts`);
 * the calls after cart mutations exist only so the cart page shows the fee the
 * customer is about to pay. If you ever move the initiate call, move this with
 * it.
 *
 * ⚠ It follows that a client that never calls this checks out without the fee.
 * That is a real gap and it is not closed here: the alternative — refusing to
 * complete a cart whose fee line is stale — would turn any arithmetic bug in
 * this file into an order that fails AFTER the customer has paid Paystack.
 * Under-collecting a small fee is recoverable; taking money for an order that
 * then fails is not.
 *
 * The response's `changed` flag is what keeps this cheap enough to call on
 * every cart read: the common case writes nothing, and the caller re-fetches
 * the cart only when the fee line actually moved.
 */

const round2 = (n: number): number => Math.round(n * 100) / 100;

type CartLine = {
  id: string;
  unit_price?: number | string | null;
  quantity?: number | string | null;
  metadata?: Record<string, unknown> | null;
};

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const cartId = req.params.id;
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);

  const [fee, { data: carts }] = await Promise.all([
    getPlatformFee(query),
    query.graph({
      entity: "cart",
      fields: [
        "id",
        "completed_at",
        "discount_total",
        "items.id",
        "items.unit_price",
        "items.quantity",
        "items.metadata",
      ],
      filters: { id: cartId },
    }),
  ]);

  const cart = carts[0] as
    | {
        id: string;
        completed_at?: string | null;
        discount_total?: number | null;
        items?: CartLine[] | null;
      }
    | undefined;

  if (!cart) {
    return res.status(404).json({ message: "Cart not found." });
  }

  const items = cart.items ?? [];
  const existing = items.find((i) => isPlatformFeeLine(i));

  // A completed cart is an order. Its lines are frozen and re-pricing one
  // would rewrite what a customer already paid.
  if (cart.completed_at) {
    return res.json({
      platform_fee: {
        ...fee,
        amount: existing ? round2(Number(existing.unit_price) || 0) : 0,
        changed: false,
      },
    });
  }

  const base = platformFeeBase(items, Number(cart.discount_total) || 0);
  const amount = computePlatformFee(base, fee);

  if (amount <= 0) {
    // No fee configured, or nothing to charge one on. The line must be REMOVED
    // rather than zeroed — a "Platform Fee GH₵0.00" row reads as a charge that
    // failed to calculate.
    if (existing) {
      await deleteLineItemsWorkflow(req.scope).run({
        input: { cart_id: cart.id, ids: [existing.id] },
      });
    }
    return res.json({
      platform_fee: { ...fee, amount: 0, changed: !!existing },
    });
  }

  let changed = false;
  if (!existing) {
    await addToCartWorkflow(req.scope).run({
      input: {
        cart_id: cart.id,
        items: [
          {
            title: PLATFORM_FEE_TITLE,
            quantity: 1,
            // Passing `unit_price` is what makes Medusa mark the line
            // `is_custom_price`, which is in turn what stops its repricing
            // pass — which has no variant to price this from — blanking it.
            unit_price: amount,
            // Not a good: nothing to ship, and a promotion must not discount
            // the fee (the fee is already computed on the DISCOUNTED base, so
            // discounting it again would apply the promotion twice).
            requires_shipping: false,
            is_discountable: false,
            metadata: { [PLATFORM_FEE_ITEM_FLAG]: true },
          },
        ],
      },
    });
    changed = true;
  } else if (round2(Number(existing.unit_price) || 0) !== amount) {
    await updateLineItemInCartWorkflow(req.scope).run({
      input: {
        cart_id: cart.id,
        item_id: existing.id,
        update: { unit_price: amount },
      },
    });
    changed = true;
  }

  return res.json({ platform_fee: { ...fee, amount, changed } });
}
