import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import type { IAuthModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"

/**
 * Admin emails are admin-only (client, 2026-10-06).
 *
 * Medusa keeps ONE emailpass identity per email, shared by staff (`user`) and
 * customers. A staff-only identity (app_metadata.user_id, no customer_id)
 * therefore answers the storefront's customer routes too:
 *
 * - `POST /auth/customer/emailpass` → 200 with an actor-less token that every
 *   store route 401s (the storefront sign-in loop of 2026-10-06);
 * - `POST /auth/customer/emailpass/reset-password` → a CUSTOMER reset link
 *   whose `/update` rewrites the shared password, i.e. the staff member's
 *   ADMIN password;
 * - storefront sign-up "recovers" by logging in with that token and creating
 *   a customer on it, binding the admin login to a shop account.
 *
 * These guards refuse all three. The responses are indistinguishable from an
 * unknown email / wrong password, so they reveal nothing about who is staff.
 * Staff who want to shop use a different email. Identities linked to BOTH
 * (none on prod when written) are left alone — that link was deliberate.
 *
 * Mirror image of the staff-side check in subscribers/password-reset-email.ts
 * (2026-09-16), which keeps customer addresses out of the admin reset.
 */

type AppMetadata = Record<string, unknown> | null | undefined

/** Staff login with no customer account behind it. */
export function isStaffOnlyMetadata(meta: AppMetadata): boolean {
  return !!meta?.user_id && !meta?.customer_id
}

/** Whether the emailpass identity for `email` is staff-only. Matches the
 *  entity_id exactly, the same lookup Medusa's emailpass provider does. */
export async function isStaffOnlyEmail(
  authModule: IAuthModuleService,
  email: string
): Promise<boolean> {
  const [providerIdentity] = await authModule.listProviderIdentities(
    { entity_id: email, provider: "emailpass" },
    { relations: ["auth_identity"], take: 1 }
  )
  return isStaffOnlyMetadata(
    providerIdentity?.auth_identity?.app_metadata as AppMetadata
  )
}

function bodyField(req: MedusaRequest, key: string): string | null {
  const value = (req.body as Record<string, unknown> | undefined)?.[key]
  return typeof value === "string" && value ? value : null
}

/**
 * `POST /auth/customer/emailpass`: a staff-only email gets Medusa's own
 * wrong-password answer. The password is still checked first (result
 * ignored) so the refusal takes as long as a real one — a fast 401 would
 * itself tell an attacker the address is staff.
 *
 * Fails OPEN on a lookup error: the storefront refuses actor-less tokens on
 * its own (lib/actions/auth.ts), so a DB blip must not lock customers out.
 */
export async function rejectStaffOnlyCustomerLogin(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const email = bodyField(req, "email")
  if (!email) return next()
  const authModule = req.scope.resolve<IAuthModuleService>(Modules.AUTH)
  let staffOnly = false
  try {
    staffOnly = await isStaffOnlyEmail(authModule, email)
  } catch {
    return next()
  }
  if (!staffOnly) return next()

  // Same input shape as Medusa's own login route.
  await authModule
    .authenticate("emailpass", {
      actor_type: "customer",
      url: req.url,
      headers: req.headers,
      query: req.query,
      body: req.body,
      protocol: req.protocol,
    } as Parameters<IAuthModuleService["authenticate"]>[1])
    .catch(() => null)
  res.status(401).json({
    type: "unauthorized",
    message: "Invalid email or password",
  })
}

/**
 * `POST /auth/customer/emailpass/reset-password`: a staff-only email gets the
 * same bare 201 Medusa always answers (it never reveals whether an account
 * exists) and no token is generated. Fails OPEN on a lookup error — the
 * reset subscriber checks again and fails closed.
 */
export async function swallowStaffOnlyCustomerReset(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const identifier = bodyField(req, "identifier")
  if (!identifier) return next()
  try {
    const authModule = req.scope.resolve<IAuthModuleService>(Modules.AUTH)
    if (!(await isStaffOnlyEmail(authModule, identifier))) return next()
  } catch {
    return next()
  }
  res.sendStatus(201)
}

export const staffOnlyIdentityGuardMiddlewares = [
  {
    matcher: "/auth/customer/emailpass",
    method: "POST" as const,
    middlewares: [rejectStaffOnlyCustomerLogin],
  },
  {
    matcher: "/auth/customer/emailpass/reset-password",
    method: "POST" as const,
    middlewares: [swallowStaffOnlyCustomerReset],
  },
]
