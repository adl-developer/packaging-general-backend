import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { customerPasswordIdentity, getAuthedCustomer } from "../helpers";
import { GOOGLE_IDENTITY_KEY } from "../../../../utils/google-sign-in";

/**
 * GET /store/account/sign-in-methods → `{ password, google }`
 *
 * Lets Account Settings show "Set a password" to a Google-only account
 * instead of forms that need a password it doesn't have (2026-09-29).
 */
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customer = await getAuthedCustomer(req);
  const password = !!(await customerPasswordIdentity(req, customer));

  const query = req.scope.resolve("query");
  const { data } = await query.graph({
    entity: "customer",
    filters: { id: customer.id },
    fields: ["metadata"],
  });
  const meta = (data?.[0] as { metadata?: Record<string, unknown> | null })
    ?.metadata;
  const google = typeof meta?.[GOOGLE_IDENTITY_KEY] === "string";

  res.json({ password, google });
}
