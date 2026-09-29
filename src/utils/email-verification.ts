import { primaryFrontendUrl, storefrontUrlFrom } from "./frontend-url"
import { createHash, randomBytes } from "crypto"
import type { MedusaContainer } from "@medusajs/framework/types"
import type {
  ConfigModule,
  IAuthModuleService,
  ICustomerModuleService,
  IOrderModuleService,
} from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../modules/email"
import type EmailModuleService from "../modules/email/service"

/**
 * Email-verification for registered storefront accounts.
 *
 * State lives on `customer.metadata`:
 *   email_verified      — false = created after this feature shipped and not
 *                         yet verified (login is gated in the storefront).
 *                         true = verified. ABSENT = legacy account from before
 *                         the feature — treated as verified (grandfathered),
 *                         so shipping this never locks out existing customers.
 *   email_verification  — { token_hash, expires_at } for the pending link.
 *
 * Only the SHA-256 hash of the token is stored; the raw token exists solely in
 * the emailed link, so a database read can't mint a working verification URL.
 */

export const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000 // matches the email copy

export type VerifiableCustomer = {
  id: string
  email: string
  first_name?: string | null
  metadata?: Record<string, unknown> | null
}

type VerificationRecord = { token_hash: string; expires_at: number }

export function hashVerificationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

/** True only for accounts explicitly awaiting verification (absent = legacy = verified). */
export function isUnverified(
  metadata: Record<string, unknown> | null | undefined
): boolean {
  return metadata?.email_verified === false
}

export function buildVerifyUrl(
  email: string,
  token: string,
  /** Storefront the customer signed up / asked on; absent = primary. */
  frontendUrl: string = primaryFrontendUrl()
): string {
  return `${frontendUrl}/verify-email?token=${encodeURIComponent(
    token
  )}&email=${encodeURIComponent(email)}`
}

/** Find the registered account for an email, or null. */
export async function findRegisteredCustomer(
  container: MedusaContainer,
  email: string
): Promise<VerifiableCustomer | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "customer",
    filters: { email: email.trim().toLowerCase(), has_account: true },
    fields: ["id", "email", "first_name", "metadata"],
  })
  return (data?.[0] as VerifiableCustomer | undefined) ?? null
}

/**
 * Mint a fresh verification token for the customer (replacing any earlier,
 * possibly expired one), persist its hash + expiry, and send the link. Used by
 * both the signup subscriber and the "Verify email" resend route.
 */
export async function issueVerificationEmail(
  container: MedusaContainer,
  customer: VerifiableCustomer,
  /** The storefront the request came from; absent = the one recorded on the
   *  customer at sign-up (`metadata.storefront_url`), else the primary. */
  site?: string
): Promise<void> {
  const siteUrl = site ?? storefrontUrlFrom(customer.metadata)
  const token = randomBytes(32).toString("base64url")
  const record: VerificationRecord = {
    token_hash: hashVerificationToken(token),
    expires_at: Date.now() + VERIFICATION_TTL_MS,
  }

  const customerModule = container.resolve<ICustomerModuleService>(
    Modules.CUSTOMER
  )
  await customerModule.updateCustomers(customer.id, {
    metadata: {
      ...(customer.metadata ?? {}),
      email_verified: false,
      email_verification: record,
    },
  })

  const emailSvc = container.resolve<EmailModuleService>(EMAIL_MODULE)
  if (!emailSvc.isEnabled()) {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
    logger.warn?.(
      "[email-verification] email module not configured — verification link NOT delivered"
    )
    return
  }
  await emailSvc.sendEmailVerification({
    email: customer.email,
    verifyUrl: buildVerifyUrl(customer.email, token, siteUrl),
    firstName: customer.first_name ?? null,
    site_url: siteUrl,
  })
}

/** Check a presented raw token against the stored hash + expiry. */
export function verificationTokenMatches(
  metadata: Record<string, unknown> | null | undefined,
  token: string
): boolean {
  const record = metadata?.email_verification as
    | Partial<VerificationRecord>
    | undefined
  return (
    typeof record?.token_hash === "string" &&
    typeof record?.expires_at === "number" &&
    record.expires_at > Date.now() &&
    record.token_hash === hashVerificationToken(token)
  )
}

/**
 * Flip the account to verified, drop the pending token, and attach any guest
 * orders placed with this email to the account. Order linking mirrors the
 * order-lookup claim route's ownership rule: orders owned by another
 * REGISTERED account are never taken; the anonymous guest-checkout customer
 * (has_account=false) is expected and gets replaced. Email ownership was just
 * proven by the clicked link, so no per-order shared secret is needed here.
 */
export async function markEmailVerified(
  container: MedusaContainer,
  customer: VerifiableCustomer
): Promise<{ linkedOrders: number }> {
  const metadata = { ...(customer.metadata ?? {}) }
  delete metadata.email_verification
  metadata.email_verified = true

  const customerModule = container.resolve<ICustomerModuleService>(
    Modules.CUSTOMER
  )
  await customerModule.updateCustomers(customer.id, { metadata })

  return { linkedOrders: await linkGuestOrders(container, customer) }
}

/**
 * Mint a real customer login JWT for the just-verified account — the same
 * token shape and signer `POST /auth/customer/emailpass` produces, so the
 * storefront can drop it straight into its auth cookie (auto-login after
 * clicking the verification link).
 *
 * Safe to expose ONLY on the fresh-verification path: the emailed token is
 * single-use (deleted by markEmailVerified), so a re-clicked link verifies
 * idempotently but never yields another session. Best-effort — any miss
 * returns null and the customer simply signs in manually.
 */
export async function mintCustomerLoginToken(
  container: MedusaContainer,
  customer: VerifiableCustomer
): Promise<string | null> {
  try {
    const authModule = container.resolve<IAuthModuleService>(Modules.AUTH)
    const [providerIdentity] = await authModule.listProviderIdentities(
      {
        entity_id: customer.email.trim().toLowerCase(),
        provider: "emailpass",
      },
      { relations: ["auth_identity"] }
    )
    const authIdentity = providerIdentity?.auth_identity
    const appMetadata = (authIdentity?.app_metadata ?? {}) as Record<
      string,
      unknown
    >
    // The identity must already belong to THIS customer — never mint a token
    // for a half-linked or foreign identity.
    if (!authIdentity?.id || appMetadata.customer_id !== customer.id) {
      return null
    }

    const { projectConfig } = container.resolve<ConfigModule>(
      ContainerRegistrationKeys.CONFIG_MODULE
    )
    const { http } = projectConfig
    return generateJwtToken(
      {
        actor_id: customer.id,
        actor_type: "customer",
        auth_identity_id: authIdentity.id,
        auth_provider: "emailpass",
        app_metadata: { ...appMetadata, customer_id: customer.id },
        user_metadata: providerIdentity?.user_metadata ?? {},
      },
      {
        secret: http.jwtSecret,
        expiresIn: http.jwtExpiresIn,
        jwtOptions: http.jwtOptions,
      }
    )
  } catch (err) {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
    logger.warn?.(
      `[email-verification] auto-login token mint failed for ${customer.id}: ${
        (err as Error)?.message ?? err
      }`
    )
    return null
  }
}

/** Best-effort guest-order adoption — a failure never fails verification.
 *  Also used by Google sign-up, where Google has proven the email. */
export async function linkGuestOrders(
  container: MedusaContainer,
  customer: VerifiableCustomer
): Promise<number> {
  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data: orders } = await query.graph({
      entity: "order",
      filters: { email: customer.email.trim().toLowerCase() },
      fields: ["id", "customer_id"],
    })

    const rows = (orders ?? []) as { id: string; customer_id?: string | null }[]
    const candidates = rows.filter((o) => o.customer_id !== customer.id)
    if (candidates.length === 0) return 0

    // One batched owner lookup: only orders that are unowned or owned by an
    // anonymous guest customer may be adopted.
    const ownerIds = [
      ...new Set(candidates.map((o) => o.customer_id).filter(Boolean)),
    ] as string[]
    const registeredOwners = new Set<string>()
    if (ownerIds.length > 0) {
      const { data: owners } = await query.graph({
        entity: "customer",
        filters: { id: ownerIds },
        fields: ["id", "has_account"],
      })
      for (const o of (owners ?? []) as {
        id: string
        has_account?: boolean
      }[]) {
        if (o.has_account) registeredOwners.add(o.id)
      }
    }

    const adoptable = candidates.filter(
      (o) => !o.customer_id || !registeredOwners.has(o.customer_id)
    )
    const orderModule = container.resolve<IOrderModuleService>(Modules.ORDER)
    for (const order of adoptable) {
      await orderModule.updateOrders(order.id, { customer_id: customer.id })
    }
    return adoptable.length
  } catch (err) {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
    logger.warn?.(
      `[email-verification] guest-order linking failed for ${customer.id}: ${
        (err as Error)?.message ?? err
      }`
    )
    return 0
  }
}
