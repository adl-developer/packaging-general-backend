import {
  authenticate,
  type AuthenticatedMedusaRequest,
  type MedusaNextFunction,
  type MedusaRequest,
  type MedusaResponse,
} from "@medusajs/framework/http"
import type { IAuthModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { isStaffOnlyMetadata } from "./staff-only-identity-guard"

/**
 * Guards that keep Google sign-in (2026-09-29) on its one intended path.
 * Both close holes found in the pre-ship security review.
 */

/**
 * `POST /store/customers` is for PASSWORD sign-ups only.
 *
 * Medusa's route creates the customer with whatever `email` the body names,
 * for any token that has no customer yet — including a Google token. An
 * attacker could redeem their own Google login at Medusa's callback and
 * create an account under someone else's email, tied to THEIR Google
 * account; once the owner clicks the verification email, the attacker keeps
 * signing in with Google. Google customers are created only by
 * POST /store/auth/google/complete, which takes the email from Google.
 */
export async function rejectNonPasswordSignup(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const authIdentityId = (req as AuthenticatedMedusaRequest).auth_context
    ?.auth_identity_id
  if (!authIdentityId) return next() // Medusa's own auth answers this case

  const authModule = req.scope.resolve<IAuthModuleService>(Modules.AUTH)
  const identity = await authModule
    .retrieveAuthIdentity(authIdentityId, { relations: ["provider_identities"] })
    .catch(() => null)
  const hasPassword = !!identity?.provider_identities?.some(
    (p) => p.provider === "emailpass"
  )
  if (!hasPassword) {
    res.status(403).json({
      type: "not_allowed",
      message: "Accounts for this sign-in method are created automatically.",
    })
    return
  }
  // Admin emails are admin-only (staff-only-identity-guard.ts): a staff
  // login must never gain a customer account.
  if (isStaffOnlyMetadata(identity?.app_metadata)) {
    res.status(403).json({
      type: "not_allowed",
      message: "An account can't be created with these details.",
    })
    return
  }
  next()
}

export const customerSignupGuardMiddlewares = [
  {
    matcher: "/store/customers",
    method: "POST" as const,
    middlewares: [
      // Run Medusa's own check here too, so auth_context is populated
      // regardless of how core and project middlewares are ordered.
      authenticate("customer", ["session", "bearer"], {
        allowUnregistered: true,
      }),
      rejectNonPasswordSignup,
    ],
  },
]

/**
 * Staff sign in with email and password only. `authMethodsPerActor` says so,
 * but Medusa checks it on the callback's POST only — the GET callback would
 * redeem a Google sign-in as a staff (`user`) token. Refuse every non-
 * emailpass provider under /auth/user/ on every method.
 */
export function rejectStaffNonPasswordProviders(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  // originalUrl, not path: a matcher-mounted middleware sees `req.path`
  // relative to its mount point ("/google/callback"), which never matched.
  const m = /^\/auth\/user\/([^/?#]+)/.exec(req.originalUrl ?? req.url ?? "")
  const provider = m?.[1]
  // Every route under /auth/user/ is /auth/user/:auth_provider/…
  if (provider && provider !== "emailpass") {
    res.status(403).json({
      type: "not_allowed",
      message: "Staff sign in with email and password.",
    })
    return
  }
  next()
}

export const staffProviderGuardMiddlewares = [
  { matcher: "/auth/user/*", middlewares: [rejectStaffNonPasswordProviders] },
]
