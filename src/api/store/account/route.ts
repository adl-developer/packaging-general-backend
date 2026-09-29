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
import {
  customerPasswordIdentity,
  getAuthedCustomer,
  verifyPassword,
} from "./helpers";
import { requestStorefrontUrl } from "../../../utils/frontend-url";
import { GOOGLE_IDENTITY_KEY } from "../../../utils/google-sign-in";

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
  // …and a linked Google login too (2026-09-29): it keeps the customer's
  // name, email and picture, and would otherwise outlive the account.
  // The password login is looked up too: from a Google session it isn't the
  // session's own identity.
  const googleIdentityId = await linkedGoogleIdentity(req, customer.id);
  const passwordIdentity = await customerPasswordIdentity(req, customer);
  const authModule = req.scope.resolve<IAuthModuleService>(Modules.AUTH);
  await authModule.deleteAuthIdentities([
    ...new Set(
      [
        req.auth_context.auth_identity_id,
        googleIdentityId,
        passwordIdentity?.auth_identity_id,
      ].filter((id): id is string => !!id)
    ),
  ]);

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

/** The Google auth identity recorded on the customer at link/sign-up. */
async function linkedGoogleIdentity(
  req: AuthenticatedMedusaRequest,
  customerId: string
): Promise<string | null> {
  const query = req.scope.resolve("query");
  const { data } = await query.graph({
    entity: "customer",
    filters: { id: customerId },
    fields: ["metadata"],
  });
  const id = (data?.[0] as { metadata?: Record<string, unknown> | null })
    ?.metadata?.[GOOGLE_IDENTITY_KEY];
  return typeof id === "string" && id ? id : null;
}
