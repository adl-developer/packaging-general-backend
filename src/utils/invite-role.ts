import { PORTAL_ROLES, type PortalRole } from "../api/admin/pg/roles"

/**
 * Pure decision behind `subscribers/invite-accepted-role.ts`.
 *
 * WHY THIS IS NEEDED AT ALL: `POST /admin/pg/users/invites` writes the chosen
 * role to `invite.metadata.role`, but Medusa's `acceptInviteWorkflow` builds
 * the new user from `input.user` plus `getInviteRolesStep` — which reads the
 * feature-flagged RBAC module link, NOT metadata, and returns `[]` when that
 * module is absent (it is, here). `invite.metadata` is never copied onto
 * `user.metadata`, so without a subscriber a user invited as "Admin" signs up
 * with no role and `resolveRole` gives them the LOWEST privilege. That fails
 * closed, but silently — the super-admin gets no signal.
 *
 * Kept separate from the subscriber (and out of `src/subscribers/`, which is a
 * Medusa RESOURCE DIR) so the rule is unit-testable without a container.
 */

export type InviteRoleDecision =
  | { write: true; role: PortalRole }
  | {
      write: false
      reason: "no-role-on-invite" | "invalid-role" | "already-set"
    }

function validRole(raw: unknown): PortalRole | null {
  // Blank/whitespace counts as unset — same rule as `resolveRole`, so the two
  // can never disagree about what an empty metadata value means.
  const value = typeof raw === "string" ? raw.trim() : ""
  return (PORTAL_ROLES as readonly string[]).includes(value)
    ? (value as PortalRole)
    : null
}

export function decideInviteRole(
  inviteMetadata: Record<string, unknown> | null | undefined,
  userMetadata: Record<string, unknown> | null | undefined
): InviteRoleDecision {
  const raw = inviteMetadata?.role
  const trimmed = typeof raw === "string" ? raw.trim() : ""
  if (!trimmed) {
    return { write: false, reason: "no-role-on-invite" }
  }

  const role = validRole(raw)
  if (!role) {
    // Never write an unvalidated string into user.metadata.role — an unknown
    // value there would resolve to the default anyway, and a bad write is
    // harder to spot than a logged refusal.
    return { write: false, reason: "invalid-role" }
  }

  // Don't clobber a role the user already has. A freshly created user never
  // does, so this only ever fires on a replay of the event.
  if (validRole(userMetadata?.role)) {
    return { write: false, reason: "already-set" }
  }

  return { write: true, role }
}
