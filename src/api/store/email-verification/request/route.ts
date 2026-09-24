import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import {
  findRegisteredCustomer,
  isUnverified,
  issueVerificationEmail,
} from "../../../../utils/email-verification";
import { requestStorefrontUrl } from "../../../../utils/frontend-url";
import { RequestVerificationSchema } from "../middlewares";

/**
 * POST /store/email-verification/request  { email }
 *
 * (Re)sends the verification link for an unverified account. Responds
 * { sent: true } no matter what — for a verified account, a legacy account, or
 * no account at all, nothing is sent and nothing is revealed, so this can't be
 * used to test which emails are registered. Rate-limited to one send per email
 * per minute in the middleware.
 */
export async function POST(
  req: MedusaRequest<RequestVerificationSchema>,
  res: MedusaResponse
) {
  const email = req.validatedBody.email.trim().toLowerCase();

  const customer = await findRegisteredCustomer(req.scope, email);
  if (customer && isUnverified(customer.metadata)) {
    await issueVerificationEmail(
      req.scope,
      customer,
      requestStorefrontUrl(req, customer.metadata)
    );
  }

  res.status(201).json({ sent: true });
}
