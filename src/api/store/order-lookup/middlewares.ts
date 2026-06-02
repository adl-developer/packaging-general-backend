import {
  MiddlewareRoute,
  validateAndTransformQuery,
} from "@medusajs/framework/http";
import { z } from "zod";

/**
 * Guest order tracking lookup. Requires BOTH the order number and the email it
 * was placed with — the email acts as a shared secret so order numbers can't be
 * enumerated. A mismatch returns the same 404 as a missing order.
 */
export const OrderLookupSchema = z.object({
  order_number: z.string().min(1),
  email: z.string().email(),
});

export type OrderLookupSchema = z.infer<typeof OrderLookupSchema>;

export const orderLookupMiddlewares: MiddlewareRoute[] = [
  {
    matcher: "/store/order-lookup",
    method: "GET",
    middlewares: [validateAndTransformQuery(OrderLookupSchema, {})],
  },
];
