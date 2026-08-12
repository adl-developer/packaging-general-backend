/**
 * Portal roles. Medusa users have no role column, so the role rides on
 * `user.metadata.role` (and `invite.metadata.role` for pending invites).
 *
 * ⚠ Role-gated TABS in the portal are usability only. The single place this
 * is enforced as a real permission is the cancel/refund route.
 */
export const PORTAL_ROLES = ["super-admin", "admin", "order-manager"] as const
export type PortalRole = (typeof PORTAL_ROLES)[number]

/**
 * Human labels, for backend-composed copy an operator or invitee reads (the
 * invitation email). Mirrors `ROLE_LABEL` in the portal's
 * `admin/src/lib/data/types.ts` — keep the two in step, or an invitee is told
 * a different role from the one the Users screen shows beside their invite.
 */
export const PORTAL_ROLE_LABEL: Record<PortalRole, string> = {
  "super-admin": "Super Admin",
  admin: "Admin",
  "order-manager": "Order Manager",
}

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
 * True when a metadata role write actually TAKES super-admin away from this
 * user — i.e. they hold it by metadata and not by the `SUPER_ADMIN_EMAILS`
 * bootstrap.
 *
 * An env-listed account is promoted by `resolveRole` on every request no
 * matter what its metadata says, so writing a lower role into that metadata
 * changes nothing about their access. Treating such a write as a demotion
 * makes the last-super-admin guard below fire on a change that could never
 * empty the pool.
 */
export function demotionWouldStripSuperAdmin(
  email: string | null,
  metadata: Record<string, unknown> | null,
  superAdminEmails: string[]
): boolean {
  if (email && superAdminEmails.includes(email.toLowerCase())) {
    return false
  }
  return resolveRole(null, metadata, []) === "super-admin"
}

/**
 * True when changing ONE user's role would leave zero super-admins.
 * `isSelfDemotion` only blocks demoting yourself; this catches the
 * mutual-demotion race it misses: with exactly two super-admins A and B, a
 * concurrent "A demotes B" and "B demotes A" can each pass `isSelfDemotion`
 * (neither request targets its own actor) and, read before either write
 * lands, both succeed — leaving no super-admin by a different route than the
 * one that guard exists to close.
 *
 * ⚠ Both inputs must be resolved by EFFECTIVE role (metadata OR the
 * `SUPER_ADMIN_EMAILS` bootstrap) — `demotionWouldStripSuperAdmin` for the
 * target, `countOtherSuperAdmins` for the rest. Counting metadata only, as
 * this route did until 2026-08-12, UNDER-counts the super admins that
 * actually exist: with the pool made up of env-listed accounts plus one
 * person promoted through the portal, demoting that one person was refused as
 * "the last super-admin" while the Team screen listed three of them. The
 * screen resolves effective role; a guard that answers a different question
 * from the one the screen displays reads as a bug, because it is one.
 *
 * `otherSuperAdminCount` must be computed EXCLUDING the user being changed,
 * by the caller, so this stays pure and doesn't need a container.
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
  targetWouldLoseSuperAdmin: boolean,
  nextRole: PortalRole,
  otherSuperAdminCount: number
): boolean {
  return (
    targetWouldLoseSuperAdmin &&
    nextRole !== "super-admin" &&
    otherSuperAdminCount <= 0
  )
}

/**
 * How many super admins would remain if `excludeId` were removed, counted by
 * EFFECTIVE role — metadata OR the `SUPER_ADMIN_EMAILS` bootstrap.
 *
 * Used by BOTH the delete route and the role-change route (unified 2026-08-12
 * — the role route used to ask a metadata-only version of this question and
 * refused legitimate demotions as a result; see `wouldRemoveLastSuperAdmin`).
 * Counting the bootstrap accounts is what makes the answer match the roster
 * the Team screen shows, and for deletion it is load-bearing on its own:
 * demoting an env-listed super admin is recoverable (`resolveRole` promotes
 * them straight back on their next request), but DELETING their account is
 * not — the row is gone, the auth identity is unlinked, and no env list can
 * resurrect either.
 *
 * Pure by design (takes the already-fetched rows, no container) so the rule is
 * unit-testable — same reasoning as the helpers above.
 */
export function countOtherSuperAdmins(
  users: { id: string; email?: string | null; metadata?: unknown }[],
  excludeId: string,
  superAdminEmails: string[]
): number {
  return users.filter(
    (u) =>
      u.id !== excludeId &&
      resolveRole(
        u.email ?? null,
        (u.metadata as Record<string, unknown> | null) ?? null,
        superAdminEmails
      ) === "super-admin"
  ).length
}
