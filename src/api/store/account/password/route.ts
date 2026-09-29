import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { MedusaError, Modules } from "@medusajs/framework/utils";
import type { IAuthModuleService } from "@medusajs/framework/types";
import { EMAIL_MODULE } from "../../../../modules/email";
import type EmailModuleService from "../../../../modules/email/service";
import { mintCustomerLoginToken } from "../../../../utils/email-verification";
import {
  customerMarkerKey,
  markPasswordChanged,
} from "../../../utils/token-denylist";
import { ChangePasswordSchema } from "../middlewares";
import { getAuthedCustomer, verifyPassword } from "../helpers";
import { requestStorefrontUrl } from "../../../../utils/frontend-url";

/**
 * POST /store/account/password  { current_password, new_password }
 *
 * Signed-in password change. Verifies the current password against the
 * session's OWN identity, rewrites the emailpass hash through the provider
 * (same path the reset link uses), then "signs out other devices": records
 * the change time for this auth identity so every JWT issued before it is
 * rejected by the global guard (utils/token-denylist.ts). The caller's own
 * browser gets a FRESH token in the response — minted after the marker, so
 * it survives — and the account receives the "password updated" notice.
 *
 * Response: `{ changed: true, token }`. `token` is null only if minting
 * failed; the storefront then sends the customer to sign in again, which is
 * the safe direction (their old session is already dead).
 */
export async function POST(
  req: AuthenticatedMedusaRequest<ChangePasswordSchema>,
  res: MedusaResponse
) {
  const { current_password, new_password } = req.validatedBody;

  const customer = await getAuthedCustomer(req);
  const email = customer.email.trim().toLowerCase();

  await verifyPassword(req, email, current_password);

  if (new_password === current_password) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Your new password must be different from your current one."
    );
  }

  const authModule = req.scope.resolve<IAuthModuleService>(Modules.AUTH);
  const result = await authModule.updateProvider("emailpass", {
    entity_id: email,
    password: new_password,
  });
  if (!result?.success) {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      result?.error || "The password could not be updated."
    );
  }

  // Invalidate every other session FIRST, then mint the caller's replacement
  // so the new token's iat is never older than the marker.
  // The account-wide marker also ends sessions from a linked Google login.
  await markPasswordChanged(req.auth_context.auth_identity_id);
  await markPasswordChanged(customerMarkerKey(customer.id));
  const token = await mintCustomerLoginToken(req.scope, customer);

  // Security notice — best-effort, never fails the change.
  const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE);
  await emailSvc.sendPasswordChanged({
    email,
    firstName: customer.first_name,
    site_url: requestStorefrontUrl(req),
  });

  res.json({ changed: true, token });
}
