import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { MedusaError } from "@medusajs/framework/utils";
import { EMAIL_MODULE } from "../../../../modules/email";
import type EmailModuleService from "../../../../modules/email/service";
import {
  findRegisteredCustomer,
  markEmailVerified,
  mintCustomerLoginToken,
  verificationTokenMatches,
} from "../../../../utils/email-verification";
import { ConfirmVerificationSchema } from "../middlewares";
import { requestStorefrontUrl } from "../../../../utils/frontend-url";

const INVALID_LINK =
  "This verification link is invalid or has expired. Please request a new one.";

/**
 * POST /store/email-verification/confirm  { email, token }
 *
 * Activates the account when the emailed token matches: flips
 * metadata.email_verified, attaches guest orders placed with this email
 * (ownership just proven by the link), and sends the welcome email — which
 * moved here from signup, where the verification email is sent instead.
 *
 * The FIRST successful confirm also returns a real customer login JWT
 * (`token`) so the storefront signs the customer in immediately — the emailed
 * link doubles as a one-time sign-in. Idempotent repeats (links get clicked
 * twice) still succeed quietly but WITHOUT a token: the verification secret
 * is single-use, so a shared/forwarded link can't mint further sessions.
 * Every failure mode returns the same generic message.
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

  // Auto-login: email ownership was just proven by the single-use token, so
  // this is at least as strong as a password login. Best-effort — a null
  // token just means the customer signs in manually.
  const loginToken = await mintCustomerLoginToken(req.scope, customer);

  // Welcome the now-active account — best-effort, never blocks verification.
  const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE);
  await emailSvc.sendAccountWelcome(
    customer.email,
    customer.first_name,
    requestStorefrontUrl(req, customer.metadata)
  );

  res.json({ verified: true, ...(loginToken ? { token: loginToken } : {}) });
}
