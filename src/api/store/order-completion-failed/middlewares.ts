import { MiddlewareRoute, validateAndTransformBody } from "@medusajs/framework/http";
import { z } from "zod";
import { createRateLimiter } from "../../utils/rate-limit";

/**
 * Body for POST /store/order-completion-failed — the storefront checkout
 * callback's report that a Paystack payment succeeded but `cart.complete()`
 * failed. Every field beyond the two identifiers is best-effort: the caller
 * may not always know the customer's email or exactly which lines were
 * short, so those stay optional/nullable rather than required.
 */
const shortLineItemSchema = z.object({
  title: z.string().max(300).nullish(),
  variant: z.string().max(300).nullish(),
  product_id: z.string().max(200).nullish(),
  variant_id: z.string().max(200).nullish(),
  sku: z.string().max(200).nullish(),
  requested_quantity: z.number().finite().nullish(),
  available_quantity: z.number().finite().nullish(),
});

export const OrderCompletionFailedSchema = z.object({
  reference: z.string().min(1).max(200),
  cart_id: z.string().min(1).max(200),
  customer_email: z.string().email().max(320).nullish(),
  reason: z.string().max(2000).nullish(),
  short_items: z.array(shortLineItemSchema).max(50).nullish(),
});

export type OrderCompletionFailedSchema = z.infer<
  typeof OrderCompletionFailedSchema
>;

/**
 * This fires right after a real payment, so it must never become a spam
 * vector against the staff mailbox — keyed on cart_id (per trusted IP) the
 * same way order-lookup keys on order_number.
 */
const orderCompletionFailedRateLimit = createRateLimiter({
  name: "order-completion-failed",
  windowMs: 5 * 60 * 1000,
  max: 10,
  maxPerTrusted: 100,
  key: (req) => {
    const cartId = (req.body as { cart_id?: unknown } | undefined)?.cart_id;
    return typeof cartId === "string" ? cartId.trim() : "";
  },
});

export const orderCompletionFailedMiddlewares: MiddlewareRoute[] = [
  {
    matcher: "/store/order-completion-failed",
    method: "POST",
    middlewares: [
      orderCompletionFailedRateLimit,
      validateAndTransformBody(OrderCompletionFailedSchema),
    ],
  },
];
