import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import type {
  IAuthModuleService,
  ICustomerModuleService,
} from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { createCustomerAccountWorkflow } from "@medusajs/medusa/core-flows"
import {
  findRegisteredCustomer,
  linkGuestOrders,
} from "../../../../../utils/email-verification"
import { STOREFRONT_URL_KEY, requestStorefrontUrl } from "../../../../../utils/frontend-url"
import {
  GOOGLE_IDENTITY_KEY,
  UNVERIFIED_ACCOUNT_MESSAGE,
  googleProfileOf,
  planGoogleSignIn,
} from "../../../../../utils/google-sign-in"

/**
 * POST /store/auth/google/complete — attach a fresh Google sign-in to a
 * customer (see utils/google-sign-in.ts for the rules).
 *
 * Called by the storefront's /auth/google/callback with the token Medusa's
 * Google callback returned. That token has no actor yet, so the route is
 * guarded by authenticate("customer", ["bearer"], { allowUnregistered: true })
 * in api/middlewares.ts. Afterwards the storefront calls /auth/token/refresh,
 * which re-reads the identity and issues a token carrying the customer id.
 *
 * Idempotent: a repeat (or any later sign-in) answers `existing`.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const authModule = req.scope.resolve<IAuthModuleService>(Modules.AUTH)
  let identity = await authModule.retrieveAuthIdentity(
    req.auth_context.auth_identity_id,
    { relations: ["provider_identities"] }
  )

  // A Google login left pointing at a customer that no longer exists (the
  // account was deleted — DELETE /store/account only removes the identity it
  // was called with) would mint tokens for a ghost and fail silently on every
  // sign-in. Detach it and carry on as a first sign-in.
  const attachedId = identity.app_metadata?.customer_id
  const attachedCustomer =
    typeof attachedId === "string" && attachedId
      ? await loadCustomer(req, attachedId)
      : null
  if (typeof attachedId === "string" && attachedId && !attachedCustomer) {
    const app_metadata = { ...(identity.app_metadata ?? {}), customer_id: null }
    await authModule.updateAuthIdentities({ id: identity.id, app_metadata })
    identity = { ...identity, app_metadata }
  }

  const profile = googleProfileOf(identity)
  const existing = profile
    ? await findRegisteredCustomer(req.scope, profile.email)
    : null
  const plan = planGoogleSignIn(identity, existing, attachedCustomer)

  switch (plan.action) {
    case "not_google":
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "This sign-in is not a Google sign-in."
      )
    case "no_email":
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Google did not share an email address for this account."
      )
    case "unverified_account":
      return res
        .status(409)
        .json({ code: "unverified_account", message: UNVERIFIED_ACCOUNT_MESSAGE })
    case "existing":
      return res.json({ status: "existing" })
    case "link": {
      await authModule.updateAuthIdentities({
        id: identity.id,
        app_metadata: {
          ...(identity.app_metadata ?? {}),
          customer_id: plan.customerId,
        },
      })
      // Remember the Google login on the account, so deleting the account
      // deletes it too (it holds the customer's name, email and picture).
      const customerModule = req.scope.resolve<ICustomerModuleService>(
        Modules.CUSTOMER
      )
      await customerModule.updateCustomers(plan.customerId, {
        metadata: {
          ...(existing?.metadata ?? {}),
          [GOOGLE_IDENTITY_KEY]: identity.id,
        },
      })
      return res.json({ status: "linked" })
    }
    case "create": {
      const storefront = requestStorefrontUrl(req, null)
      const { result: customer } = await createCustomerAccountWorkflow(
        req.scope
      ).run({
        input: {
          authIdentityId: identity.id,
          customerData: {
            email: plan.profile.email,
            first_name: plan.profile.firstName ?? undefined,
            last_name: plan.profile.lastName ?? undefined,
            // Google refuses unverified emails, so the account starts
            // verified. The customer.created subscriber sees this flag and
            // sends the welcome email instead of a verification link.
            metadata: {
              email_verified: true,
              signup_method: "google",
              [GOOGLE_IDENTITY_KEY]: identity.id,
              [STOREFRONT_URL_KEY]: storefront,
            },
          },
        },
      })
      // Ownership of the email is proven, exactly as a clicked verification
      // link would prove it, so guest orders placed with it move in too.
      await linkGuestOrders(req.scope, {
        id: customer.id,
        email: plan.profile.email,
      })
      return res.json({ status: "created" })
    }
  }
}

/** The live (not soft-deleted) customer with this id, or null. */
async function loadCustomer(
  req: AuthenticatedMedusaRequest,
  id: string
): Promise<{ id: string; metadata?: Record<string, unknown> | null } | null> {
  const query = req.scope.resolve("query")
  const { data } = await query.graph({
    entity: "customer",
    filters: { id },
    fields: ["id", "metadata"],
  })
  return (data?.[0] as { id: string; metadata?: Record<string, unknown> | null }) ?? null
}
