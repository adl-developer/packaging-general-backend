import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import type { IAuthModuleService } from "@medusajs/framework/types";
import { MedusaError, Modules } from "@medusajs/framework/utils";
import { EMAIL_MODULE } from "../../../../modules/email";
import type EmailModuleService from "../../../../modules/email/service";
import { requestStorefrontUrl } from "../../../../utils/frontend-url";
import { customerPasswordIdentity, getAuthedCustomer } from "../helpers";
import type { SetPasswordSchema } from "../middlewares";

/** A password can only be added within this long of signing in. */
export const RECENT_SIGN_IN_SECONDS = 15 * 60;

export const RECENT_SIGN_IN_MESSAGE =
  "For your security, please sign out and sign in with Google again, then set your password.";

/**
 * POST /store/account/set-password  { password }
 *
 * Adds an email + password login to a Google-only account (2026-09-29), so
 * both sign-in methods work and the password-protected settings (change
 * email, delete account) become available.
 *
 * Guards:
 *  - The account must have no password yet (changing one is
 *    POST /store/account/password, which asks for the current one).
 *  - The session must be FRESH: a stolen session could otherwise turn a
 *    24-hour token into a permanent password. Google just proved the person
 *    at sign-in; this asks that it was recent.
 *  - An emailpass login already holding this email is only taken over when
 *    it belongs to nobody (a signup abandoned before its account was
 *    created). One attached to a staff user or another customer is never
 *    touched: the emailpass identity is SHARED between customer and staff.
 *  - The account owner gets the "password changed" security email.
 */
export async function POST(
  req: AuthenticatedMedusaRequest<SetPasswordSchema>,
  res: MedusaResponse
) {
  const { password } = req.validatedBody;
  const customer = await getAuthedCustomer(req);
  const email = customer.email.trim().toLowerCase();

  if (await customerPasswordIdentity(req, customer)) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Your account already has a password. Use Change password instead."
    );
  }

  if (!isRecentSignIn(req.headers.authorization, Date.now() / 1000)) {
    return res
      .status(403)
      .json({ code: "recent_sign_in_required", message: RECENT_SIGN_IN_MESSAGE });
  }

  const authModule = req.scope.resolve<IAuthModuleService>(Modules.AUTH);
  const existing = await authModule.listProviderIdentities(
    { entity_id: email, provider: "emailpass" },
    { relations: ["auth_identity"] }
  );

  let authIdentityId: string;
  if (existing.length > 0) {
    const row = existing[0];
    const app = (row.auth_identity?.app_metadata ?? {}) as Record<string, unknown>;
    if (app.customer_id || app.user_id || !row.auth_identity_id) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "We couldn't add a password to this account. Please contact support."
      );
    }
    // Abandoned signup: replace its password (whoever set it loses it), then
    // attach it to this account.
    const updated = await authModule.updateProvider("emailpass", {
      entity_id: email,
      password,
    });
    if (!updated?.success) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        updated?.error || "The password could not be saved."
      );
    }
    authIdentityId = row.auth_identity_id;
    await authModule.updateAuthIdentities({
      id: authIdentityId,
      app_metadata: { ...app, customer_id: customer.id },
    });
  } else {
    const registered = await authModule.register("emailpass", {
      url: req.url,
      headers: {},
      query: {},
      body: { email, password },
      protocol: req.protocol,
    } as Parameters<IAuthModuleService["register"]>[1]);
    if (!registered.success || !registered.authIdentity?.id) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        registered.error || "The password could not be saved."
      );
    }
    authIdentityId = registered.authIdentity.id;
    await authModule.updateAuthIdentities({
      id: authIdentityId,
      app_metadata: { customer_id: customer.id },
    });
  }

  const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE);
  await emailSvc.sendPasswordChanged({
    email,
    firstName: customer.first_name,
    site_url: requestStorefrontUrl(req),
  });

  res.json({ set: true });
}

/** The bearer token was issued within RECENT_SIGN_IN_SECONDS. The signature
 *  was already verified by authenticate(); this only reads `iat`. */
export function isRecentSignIn(
  authorization: string | string[] | undefined,
  nowSeconds: number
): boolean {
  const header = Array.isArray(authorization) ? authorization[0] : authorization;
  const token = (header ?? "").replace(/^bearer\s+/i, "").trim();
  try {
    const claims = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")
    ) as { iat?: unknown };
    return (
      typeof claims.iat === "number" &&
      nowSeconds - claims.iat <= RECENT_SIGN_IN_SECONDS
    );
  } catch {
    return false;
  }
}
