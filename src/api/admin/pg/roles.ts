/**
 * Portal roles. Medusa users have no role column, so the role rides on
 * `user.metadata.role` (and `invite.metadata.role` for pending invites).
 *
 * ⚠ Role-gated TABS in the portal are usability only. The single place this
 * is enforced as a real permission is the cancel/refund route.
 */
export const PORTAL_ROLES = ["super-admin", "admin", "order-manager"] as const
export type PortalRole = (typeof PORTAL_ROLES)[number]

/** Highest first — index doubles as the privilege rank. */
const RANK: PortalRole[] = ["super-admin", "admin", "order-manager"]

/** Missing/unknown metadata resolves HERE — the least privilege. */
const DEFAULT_ROLE: PortalRole = "order-manager"

/**
 * Bootstrap escape hatch. Existing users have no role metadata, and neither
 * default is safe on its own: lowest locks everyone out of assigning roles,
 * highest silently grants refund rights to everyone. An explicit env list is
 * auditable, survives a DB restore, and cannot be escalated from inside the app.
 */
export function parseSuperAdminEmails(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
}

export function resolveRole(
  email: string | null,
  metadata: Record<string, unknown> | null,
  superAdminEmails: string[]
): PortalRole {
  if (email && superAdminEmails.includes(email.toLowerCase())) {
    return "super-admin"
  }
  const raw = metadata?.role
  // Blank/whitespace counts as unset — the same trap as cleared inventory
  // thresholds, where "" would otherwise read back as a real value.
  const value = typeof raw === "string" ? raw.trim() : ""
  return (PORTAL_ROLES as readonly string[]).includes(value)
    ? (value as PortalRole)
    : DEFAULT_ROLE
}

export function roleAtLeast(role: PortalRole, minimum: PortalRole): boolean {
  return RANK.indexOf(role) <= RANK.indexOf(minimum)
}

/**
 * True when a role change would strip the ACTING user of their own
 * super-admin status. Without this guard, the last super-admin can demote
 * themselves and lock everyone out of role management, with no way back
 * except editing the database directly.
 *
 * Deliberately compares raw ids as given — the caller is responsible for
 * resolving both to the same id shape before calling this (Medusa's
 * `actor_id`/route `:id` param are both plain user ids here, no aliasing).
 */
export function isSelfDemotion(
  actorId: string | null,
  targetId: string,
  nextRole: PortalRole
): boolean {
  return actorId !== null && actorId === targetId && nextRole !== "super-admin"
}

/**
 * True when changing ONE user's role would leave zero super-admins BY
 * METADATA. `isSelfDemotion` only blocks demoting yourself; this catches the
 * mutual-demotion race it misses: with exactly two metadata super-admins A
 * and B, a concurrent "A demotes B" and "B demotes A" can each pass
 * `isSelfDemotion` (neither request targets its own actor) and, read before
 * either write lands, both succeed — leaving no metadata super-admin by a
 * different route than the one that guard exists to close.
 *
 * `otherSuperAdminCount` must be computed EXCLUDING the user being changed,
 * by the caller, from a metadata-only resolution
 * (`resolveRole(null, metadata, [])` — no email/env bootstrap) so this stays
 * pure and doesn't need a container.
 *
 * ⚠ This NARROWS but does not ELIMINATE the race described above — there is
 * no transaction wrapping the read of `otherSuperAdminCount` and the
 * eventual write, so two concurrent requests can still both observe
 * `otherSuperAdminCount >= 1` before either lands. Accepted as a bounded
 * residual risk, not an open-ended one: anyone listed in `SUPER_ADMIN_EMAILS`
 * always resolves to super-admin regardless of metadata (see `resolveRole`),
 * so a metadata lockout reached this way is recoverable by an env-listed
 * operator, not catastrophic — which is why a heavier fix (DB transaction or
 * advisory lock around the read-then-write) wasn't added for this task.
 */
export function wouldRemoveLastSuperAdmin(
  targetIsCurrentlySuperAdminByMetadata: boolean,
  nextRole: PortalRole,
  otherSuperAdminCount: number
): boolean {
  return (
    targetIsCurrentlySuperAdminByMetadata &&
    nextRole !== "super-admin" &&
    otherSuperAdminCount <= 0
  )
}
