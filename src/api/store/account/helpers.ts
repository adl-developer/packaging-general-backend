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

/**
 * Re-verify the account password for a sensitive mutation. Uses the emailpass
 * provider's own authenticate (same hashing/comparison as login) and requires
 * the resolved identity to be the SAME identity the bearer token belongs to —
 * a valid password for some other account proves nothing.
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

  const matchesSession =
    result.success &&
    result.authIdentity?.id != null &&
    result.authIdentity.id === req.auth_context?.auth_identity_id;

  if (!matchesSession) {
    throw new MedusaError(
      MedusaError.Types.UNAUTHORIZED,
      "Incorrect password."
    );
  }
}
