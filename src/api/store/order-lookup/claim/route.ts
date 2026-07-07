import {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { MedusaError, Modules } from "@medusajs/framework/utils";
import type { IOrderModuleService } from "@medusajs/framework/types";
import { OrderClaimSchema } from "../middlewares";
import { findOrderForLookup, NOT_FOUND_MESSAGE } from "../helpers";

/**
 * POST /store/order-lookup/claim
 * { order_number, email } — requires a customer bearer token.
 *
 * Links a guest order to the authenticated customer (the post-checkout
 * "Create Your Account" dialog). Three locks, all of which must match:
 *   1. order_number + email is the usual order-lookup shared secret
 *      (generic 404 on any miss, so orders can't be enumerated);
 *   2. the AUTHENTICATED customer's email must equal the order email —
 *      a valid token for some other account can't claim this order;
 *   3. an order already owned by a different registered account is refused
 *      (guest placeholder customers, has_account=false, are replaceable).
 */
export async function POST(
  req: AuthenticatedMedusaRequest<OrderClaimSchema>,
  res: MedusaResponse
) {
  const { order_number, email } = req.validatedBody;
  const customerId = req.auth_context?.actor_id;
  if (!customerId) {
    throw new MedusaError(
      MedusaError.Types.UNAUTHORIZED,
      "You must be signed in to link an order."
    );
  }

  const order = await findOrderForLookup(req.scope, order_number, email, [
    "id",
    "email",
    "customer_id",
  ]);

  const query = req.scope.resolve("query");
  const { data: claimants } = await query.graph({
    entity: "customer",
    filters: { id: customerId },
    fields: ["id", "email"],
  });
  const claimant = claimants?.[0] as
    | { id?: string; email?: string | null }
    | undefined;

  // Lock 2: token owner's email must be the order's email.
  if (
    !claimant?.email ||
    claimant.email.trim().toLowerCase() !==
      (order.email ?? "").trim().toLowerCase()
  ) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, NOT_FOUND_MESSAGE);
  }

  // Idempotent: already linked to this account.
  if (order.customer_id === customerId) {
    return res.json({ linked: true });
  }

  // Lock 3: never steal an order from another REGISTERED account. The guest
  // placeholder customer created at checkout (has_account=false) is expected
  // and gets replaced.
  if (order.customer_id) {
    const { data: owners } = await query.graph({
      entity: "customer",
      filters: { id: order.customer_id },
      fields: ["id", "has_account"],
    });
    const owner = owners?.[0] as { has_account?: boolean } | undefined;
    if (owner?.has_account) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, NOT_FOUND_MESSAGE);
    }
  }

  const orderModuleService = req.scope.resolve<IOrderModuleService>(
    Modules.ORDER
  );
  await orderModuleService.updateOrders(order.id!, {
    customer_id: customerId,
  });

  return res.json({ linked: true });
}
