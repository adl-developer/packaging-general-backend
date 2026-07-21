import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { MedusaError } from "@medusajs/framework/utils";
import { EMAIL_MODULE } from "../../../../modules/email";
import type EmailModuleService from "../../../../modules/email/service";
import {
  findRegisteredCustomer,
  markEmailVerified,
  verificationTokenMatches,
} from "../../../../utils/email-verification";
import { ConfirmVerificationSchema } from "../middlewares";

const INVALID_LINK =
  "This verification link is invalid or has expired. Please request a new one.";

/**
 * POST /store/email-verification/confirm  { email, token }
 *
 * Activates the account when the emailed token matches: flips
 * metadata.email_verified, attaches guest orders placed with this email
 * (ownership just proven by the link), and sends the welcome email — which
 * moved here from signup, where the verification email is sent instead.
 * Idempotent: confirming an already-verified account succeeds quietly (links
 * get clicked twice). Every failure mode returns the same generic message.
 */
export async function POST(
  req: MedusaRequest<ConfirmVerificationSchema>,
  res: MedusaResponse
) {
  const { token } = req.validatedBody;
  const email = req.validatedBody.email.trim().toLowerCase();

  const customer = await findRegisteredCustomer(req.scope, email);
  if (customer?.metadata?.email_verified === true) {
    return res.json({ verified: true });
  }
  if (!customer || !verificationTokenMatches(customer.metadata, token)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, INVALID_LINK);
  }

  await markEmailVerified(req.scope, customer);

  // Welcome the now-active account — best-effort, never blocks verification.
  const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE);
  await emailSvc.sendAccountWelcome(customer.email, customer.first_name);

  res.json({ verified: true });
}
