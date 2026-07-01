import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { Modules } from "@medusajs/framework/utils";
import type { IOrderModuleService } from "@medusajs/framework/types";
import { OrderNotificationPreferencesSchema } from "../middlewares";
import { findOrderForLookup } from "../helpers";

/**
 * POST /store/order-lookup/notification-preferences
 * { order_number, email, notify_email, notify_sms }
 *
 * Persists the customer's order-update channel preference onto
 * `order.metadata`. Same shared-secret rule as the other order-lookup
 * routes: a miss on order_number/email returns the generic 404, so this
 * can't be used to toggle preferences on someone else's order.
 */
export async function POST(
  req: MedusaRequest<OrderNotificationPreferencesSchema>,
  res: MedusaResponse
) {
  const { order_number, email, notify_email, notify_sms } = req.validatedBody;

  const order = await findOrderForLookup(req.scope, order_number, email, [
    "id",
    "email",
    "metadata",
  ]);

  const orderModuleService = req.scope.resolve<IOrderModuleService>(
    Modules.ORDER
  );
  await orderModuleService.updateOrders(order.id!, {
    metadata: {
      ...(order.metadata ?? {}),
      notify_email,
      notify_sms,
    },
  });

  return res.json({ notify_email, notify_sms });
}
