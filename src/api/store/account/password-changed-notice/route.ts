import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { EMAIL_MODULE } from "../../../../modules/email";
import type EmailModuleService from "../../../../modules/email/service";
import { getAuthedCustomer } from "../helpers";
import { requestStorefrontUrl } from "../../../../utils/frontend-url";

/**
 * POST /store/account/password-changed-notice
 *
 * Sends the "Your password has been updated" security email to the
 * authenticated customer. Called by the storefront right after a successful
 * password reset (Medusa's emailpass update emits no event of its own).
 * Requiring the bearer token means only a session for THIS account can
 * trigger the notice, and it can only go to the account's own email.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const customer = await getAuthedCustomer(req);
  const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE);
  const result = await emailSvc.sendPasswordChanged({
    email: customer.email,
    firstName: customer.first_name,
    site_url: requestStorefrontUrl(req),
  });
  res.json({ sent: result.sent });
}
