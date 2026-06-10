import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { revokeToken } from "../../../utils/token-denylist";

/**
 * POST /store/auth/revoke — denylist the presented customer JWT (logout).
 *
 * Guarded by authenticate("customer", ["bearer"]) in api/middlewares.ts, so
 * only a token that still verifies can be revoked — garbage can't be used to
 * stuff the denylist, and an already-expired token is rejected for free.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const header = req.headers.authorization;
  const token =
    typeof header === "string" && /^bearer\s+/i.test(header)
      ? header.replace(/^bearer\s+/i, "").trim()
      : null;

  if (token) {
    await revokeToken(token);
  }
  res.status(200).json({ revoked: Boolean(token) });
}
