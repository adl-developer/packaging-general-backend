import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { MedusaError, Modules } from "@medusajs/framework/utils";
import type {
  IAuthModuleService,
  ICustomerModuleService,
} from "@medusajs/framework/types";
import { EMAIL_MODULE } from "../../../../modules/email";
import type EmailModuleService from "../../../../modules/email/service";
import { ChangeEmailSchema } from "../middlewares";
import { getAuthedCustomer, verifyPassword } from "../helpers";
import { requestStorefrontUrl } from "../../../../utils/frontend-url";

/**
 * POST /store/account/email  { new_email, password }
 *
 * Changes the account's login email: verifies the current password, updates
 * the emailpass provider identity's `entity_id` (the credential the customer
 * signs in with) AND the customer record's email, then sends the
 * "email address updated" notice to both the new and the old address.
 */
export async function POST(
  req: AuthenticatedMedusaRequest<ChangeEmailSchema>,
  res: MedusaResponse
) {
  const { new_email, password } = req.validatedBody;
  const newEmail = new_email.trim().toLowerCase();

  const customer = await getAuthedCustomer(req);
  const oldEmail = customer.email.trim().toLowerCase();
  if (newEmail === oldEmail) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "That is already your email address."
    );
  }

  await verifyPassword(req, oldEmail, password);

  const authModule = req.scope.resolve<IAuthModuleService>(Modules.AUTH);

  // The new address must not belong to another login.
  const taken = await authModule.listProviderIdentities({
    entity_id: newEmail,
    provider: "emailpass",
  });
  if (taken.length > 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "That email address is already in use."
    );
  }

  // …nor to another registered customer account.
  const query = req.scope.resolve("query");
  const { data: existing } = await query.graph({
    entity: "customer",
    filters: { email: newEmail, has_account: true },
    fields: ["id"],
  });
  if ((existing ?? []).some((c: { id: string }) => c.id !== customer.id)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "That email address is already in use."
    );
  }

  // The bearer token's own emailpass identity — the credential to rewrite.
  const identities = await authModule.listProviderIdentities({
    auth_identity_id: req.auth_context.auth_identity_id,
    provider: "emailpass",
  });
  const identity = identities[0];
  if (!identity) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "This account does not sign in with email and password."
    );
  }

  // Credential first, then the customer record (worst interruption case:
  // login email changed, profile email one write behind — retried by support;
  // the reverse would leave a login nobody controls on the profile email).
  await authModule.updateProviderIdentities({
    id: identity.id,
    entity_id: newEmail,
  });
  const customerModule = req.scope.resolve<ICustomerModuleService>(
    Modules.CUSTOMER
  );
  await customerModule.updateCustomers(customer.id, { email: newEmail });

  // Security notices to both addresses — never fail the change over email.
  const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE);
  await Promise.all([
    emailSvc.sendEmailChanged({
      email: newEmail,
      newEmail,
      firstName: customer.first_name,
      site_url: requestStorefrontUrl(req),
    }),
    emailSvc.sendEmailChanged({
      email: oldEmail,
      newEmail,
      firstName: customer.first_name,
      site_url: requestStorefrontUrl(req),
    }),
  ]);

  res.json({ email: newEmail });
}
