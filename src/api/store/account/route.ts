import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { Modules } from "@medusajs/framework/utils";
import type {
  IAuthModuleService,
  ICustomerModuleService,
} from "@medusajs/framework/types";
import { EMAIL_MODULE } from "../../../modules/email";
import type EmailModuleService from "../../../modules/email/service";
import { revokeToken } from "../../utils/token-denylist";
import { DeleteAccountSchema } from "./middlewares";
import { getAuthedCustomer, verifyPassword } from "./helpers";
import { requestStorefrontUrl } from "../../../utils/frontend-url";

/**
 * DELETE /store/account  { password }
 *
 * Permanently closes the authenticated account: verifies the password,
 * soft-deletes the customer (orders keep their history), deletes the auth
 * identity (the login dies immediately), revokes the presented JWT, and
 * sends the "account deleted" notice.
 */
export async function DELETE(
  req: AuthenticatedMedusaRequest<DeleteAccountSchema>,
  res: MedusaResponse
) {
  const { password } = req.validatedBody;
  const customer = await getAuthedCustomer(req);

  await verifyPassword(req, customer.email, password);

  // Login first (auth identity), then the customer record. If the second
  // write fails the account can no longer be signed into but support can
  // still see the customer — the safe side of a partial failure.
  const authModule = req.scope.resolve<IAuthModuleService>(Modules.AUTH);
  await authModule.deleteAuthIdentities([req.auth_context.auth_identity_id]);

  const customerModule = req.scope.resolve<ICustomerModuleService>(
    Modules.CUSTOMER
  );
  await customerModule.softDeleteCustomers([customer.id]);

  // Kill the live session token too — deleting the identity stops NEW logins,
  // but the presented JWT would otherwise stay valid until expiry.
  const rawToken = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (rawToken) {
    await revokeToken(rawToken);
  }

  // Farewell notice — best-effort, never blocks the deletion result.
  const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE);
  await emailSvc.sendAccountDeleted({
    email: customer.email,
    firstName: customer.first_name,
    site_url: requestStorefrontUrl(req),
  });

  res.json({ deleted: true });
}
