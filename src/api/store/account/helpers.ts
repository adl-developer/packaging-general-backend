import type { AuthenticatedMedusaRequest } from "@medusajs/framework/http";
import { MedusaError, Modules } from "@medusajs/framework/utils";
import type { IAuthModuleService } from "@medusajs/framework/types";

export type AuthedCustomer = {
  id: string;
  email: string;
  first_name: string | null;
};

/** Resolve the bearer token's customer (id + email + first name). */
export async function getAuthedCustomer(
  req: AuthenticatedMedusaRequest
): Promise<AuthedCustomer> {
  const customerId = req.auth_context?.actor_id;
  if (!customerId) {
    throw new MedusaError(
      MedusaError.Types.UNAUTHORIZED,
      "You must be signed in."
    );
  }
  const query = req.scope.resolve("query");
  const { data } = await query.graph({
    entity: "customer",
    filters: { id: customerId },
    fields: ["id", "email", "first_name"],
  });
  const customer = data?.[0] as
    | { id: string; email: string | null; first_name: string | null }
    | undefined;
  if (!customer?.email) {
    throw new MedusaError(
      MedusaError.Types.UNAUTHORIZED,
      "You must be signed in."
    );
  }
  return {
    id: customer.id,
    email: customer.email,
    first_name: customer.first_name ?? null,
  };
}

export const NO_PASSWORD_MESSAGE =
  "Your account doesn't have a password yet. Set one in Account Settings first.";

type PasswordIdentity = {
  id: string;
  auth_identity_id: string;
  app_metadata: Record<string, unknown>;
};

/**
 * The customer's email + password login, or null for a Google-only account
 * (2026-09-29). Matched on the emailpass entity (the login email) AND on the
 * identity being attached to THIS customer — an unattached or foreign
 * identity with the same email is never theirs.
 */
export async function customerPasswordIdentity(
  req: AuthenticatedMedusaRequest,
  customer: { id: string; email: string }
): Promise<PasswordIdentity | null> {
  const authModule = req.scope.resolve<IAuthModuleService>(Modules.AUTH);
  const rows = await authModule.listProviderIdentities(
    { entity_id: customer.email.trim().toLowerCase(), provider: "emailpass" },
    { relations: ["auth_identity"] }
  );
  for (const row of rows) {
    const app = (row.auth_identity?.app_metadata ?? {}) as Record<string, unknown>;
    if (row.auth_identity_id && app.customer_id === customer.id) {
      return { id: row.id, auth_identity_id: row.auth_identity_id, app_metadata: app };
    }
  }
  return null;
}

/**
 * Re-verify the account password for a sensitive mutation. Uses the emailpass
 * provider's own authenticate (same hashing/comparison as login). The
 * identity the password unlocks must belong to the signed-in account: either
 * the session's own identity, or (2026-09-29) the password login attached to
 * the same customer when the session came from Google. A valid password for
 * some other account proves nothing.
 */
export async function verifyPassword(
  req: AuthenticatedMedusaRequest,
  email: string,
  password: string
): Promise<void> {
  const authModule = req.scope.resolve<IAuthModuleService>(Modules.AUTH);
  const result = await authModule.authenticate("emailpass", {
    url: req.url,
    headers: {},
    query: {},
    body: { email, password },
    protocol: req.protocol,
  } as Parameters<IAuthModuleService["authenticate"]>[1]);

  const identity = result.success ? result.authIdentity : undefined;
  const ownsIt =
    identity?.id != null &&
    (identity.id === req.auth_context?.auth_identity_id ||
      (!!req.auth_context?.actor_id &&
        (identity.app_metadata as Record<string, unknown> | undefined)
          ?.customer_id === req.auth_context.actor_id));
  if (ownsIt) return;

  // A Google-only account has no password to check — say so instead of
  // "Incorrect password", which would be true of anything they typed.
  const customerId = req.auth_context?.actor_id;
  const hasPassword = customerId
    ? await customerPasswordIdentity(req, { id: customerId, email })
        .then((p) => !!p)
        .catch(() => true)
    : true;
  if (!hasPassword) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, NO_PASSWORD_MESSAGE);
  }
  throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Incorrect password.");
}
