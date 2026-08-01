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
