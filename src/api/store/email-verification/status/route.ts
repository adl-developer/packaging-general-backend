import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { findOrderForLookup } from "../../order-lookup/helpers";
import {
  findRegisteredCustomer,
  isUnverified,
} from "../../../../utils/email-verification";
import { VerificationStatusSchema } from "../middlewares";

/**
 * POST /store/email-verification/status  { email, order_number }
 *
 * Tells the post-checkout dialog which branch to render for the order's email:
 *   none       — no registered account → show the create-account form
 *   unverified — account awaiting verification → auto-send a link
 *   verified   — active account → "you already have an account, sign in"
 *
 * Revealing account existence is an enumeration oracle, so the order_number +
 * email pair must match an order first (the guest order-lookup shared secret —
 * same generic 404 on any miss). Someone who just placed the order knows both.
 */
export async function POST(
  req: MedusaRequest<VerificationStatusSchema>,
  res: MedusaResponse
) {
  const email = req.validatedBody.email.trim().toLowerCase();
  const { order_number } = req.validatedBody;

  await findOrderForLookup(req.scope, order_number, email, ["id", "email"]);

  const customer = await findRegisteredCustomer(req.scope, email);
  const status = !customer
    ? "none"
    : isUnverified(customer.metadata)
      ? "unverified"
      : "verified";

  res.json({ status });
}
