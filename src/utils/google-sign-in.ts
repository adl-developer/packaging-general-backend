/**
 * Customer "Continue with Google" (2026-09-29) — the pure half. The route is
 * `POST /store/auth/google/complete`.
 *
 * Medusa's Google provider only proves "this person controls this Google
 * account": it creates a `google` auth identity (keyed on Google's `sub`) with
 * the profile in `user_metadata`, and refuses outright when Google has not
 * verified the email. It never attaches a customer, so the first sign-in
 * returns a token with no actor. This module decides what the identity
 * becomes:
 *
 *   existing — already attached to a customer (every later sign-in).
 *   create   — no account with this email: a new, already-verified one.
 *   link     — an account with this email exists and its email is confirmed
 *              (or it predates verification): attach Google to it (user's
 *              choice, 2026-09-29) so orders and addresses carry over.
 *   unverified_account — an account exists but its email was never
 *              confirmed. Refused: the password on it may have been set by
 *              someone who registered the address before its owner did, and
 *              linking would hand them a session into the owner's account
 *              (account pre-hijacking). The owner confirms the email first.
 */

export type GoogleProfile = {
  email: string
  firstName: string | null
  lastName: string | null
}

export type GoogleIdentityLike = {
  app_metadata?: Record<string, unknown> | null
  provider_identities?:
    | { provider: string; user_metadata?: Record<string, unknown> | null }[]
    | null
}

export type ExistingAccountLike = {
  id: string
  metadata?: Record<string, unknown> | null
}

export type GoogleSignInPlan =
  | { action: "existing"; customerId: string }
  | { action: "not_google" }
  | { action: "no_email" }
  | { action: "unverified_account" }
  | { action: "link"; customerId: string }
  | { action: "create"; profile: GoogleProfile }

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null

/** The Google profile on an auth identity, or null when it has no Google
 *  provider identity or no usable email. Email is lower-cased, matching how
 *  the storefront stores every other account's email. */
export function googleProfileOf(
  identity: GoogleIdentityLike | null | undefined
): GoogleProfile | null {
  const google = identity?.provider_identities?.find(
    (p) => p.provider === "google"
  )
  const meta = google?.user_metadata ?? {}
  const email = text(meta.email)?.toLowerCase()
  if (!email || !email.includes("@")) return null

  let firstName = text(meta.given_name)
  let lastName = text(meta.family_name)
  if (!firstName && !lastName) {
    const [first, ...rest] = (text(meta.name) ?? "").split(/\s+/).filter(Boolean)
    firstName = first ?? null
    lastName = rest.length ? rest.join(" ") : null
  }
  return { email, firstName, lastName }
}

export function planGoogleSignIn(
  identity: GoogleIdentityLike | null | undefined,
  /** The registered (has_account) customer with the Google email, if any. */
  existing: ExistingAccountLike | null,
  /** The customer the identity is already attached to (live), if any. */
  attachedCustomer: ExistingAccountLike | null = null
): GoogleSignInPlan {
  const hasGoogle = !!identity?.provider_identities?.some(
    (p) => p.provider === "google"
  )
  if (!hasGoogle) return { action: "not_google" }

  const attached = text(identity?.app_metadata?.customer_id)
  if (attached) {
    // An attached account can only be unverified if something other than
    // this flow attached it (security review 2026-09-29: Medusa's own
    // POST /store/customers, now blocked for Google tokens). Never sign
    // anyone into an account whose email nobody has proven.
    if (attachedCustomer?.metadata?.email_verified === false) {
      return { action: "unverified_account" }
    }
    return { action: "existing", customerId: attached }
  }

  const profile = googleProfileOf(identity)
  if (!profile) return { action: "no_email" }

  if (!existing) return { action: "create", profile }
  // Same rule as the storefront's sign-in gate: only an explicit `false` is
  // unverified; an absent flag is a pre-verification (grandfathered) account.
  if (existing.metadata?.email_verified === false) {
    return { action: "unverified_account" }
  }
  return { action: "link", customerId: existing.id }
}

/** Customer metadata key holding the attached Google auth identity's id, so
 *  deleting the account can delete that login too. Server-only (see
 *  api/utils/protect-customer-metadata.ts). */
export const GOOGLE_IDENTITY_KEY = "google_auth_identity_id"

export const UNVERIFIED_ACCOUNT_MESSAGE =
  "An account with this email is waiting for email confirmation. Open the confirmation link we emailed you, then you can sign in with Google."
