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
import {
  customerPasswordIdentity,
  getAuthedCustomer,
  verifyPassword,
} from "../helpers";
import { requestStorefrontUrl } from "../../../../utils/frontend-url";
import { issueVerificationEmail } from "../../../../utils/email-verification";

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

  // The account's emailpass identity — the credential to rewrite. Found via
  // the customer, not the session, so it also works from a Google session.
  const identity = await customerPasswordIdentity(req, {
    id: customer.id,
    email: oldEmail,
  });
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

  // The new address is unproven (security review 2026-09-29): the account
  // goes back to unverified and the new address gets a confirmation link.
  // Otherwise anyone could move their verified account onto someone else's
  // email, and that person's "Continue with Google" would link straight
  // into an account whose password the mover holds.
  const { data: fresh } = await query.graph({
    entity: "customer",
    filters: { id: customer.id },
    fields: ["id", "email", "first_name", "metadata"],
  });
  const current = fresh?.[0] as
    | { metadata?: Record<string, unknown> | null }
    | undefined;
  await issueVerificationEmail(
    req.scope,
    {
      id: customer.id,
      email: newEmail,
      first_name: customer.first_name,
      metadata: current?.metadata ?? null,
    },
    requestStorefrontUrl(req)
  );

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
