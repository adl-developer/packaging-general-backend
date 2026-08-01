/**
 * Pure conflict resolution for the invite-creation route.
 *
 * The `invite` model (`@medusajs/user`'s `models/invite.js`) has an
 * UNCONDITIONAL unique index on `email`, scoped only by `deleted_at IS
 * NULL` — NOT by `accepted`. So at most one live invite row can exist per
 * email, whatever its status, and creating a second one for the same email
 * hits that constraint before this route gets a chance to explain why. This
 * function decides — without touching the database — what the outcome
 * should be for an email that may already have a live invite row.
 *
 * Deliberately does NOT auto-resend an expired invite. Medusa ships
 * `refreshInviteTokensWorkflow` for exactly that, but this task's live
 * verification was explicitly out of scope (backend not running, no invite
 * email may be sent), so wiring an untested privilege-granting resend flow
 * was judged riskier than pointing the operator at Medusa's own admin, which
 * already has a delete/resend UI for invites independent of this route.
 */
export type ExistingInvite = {
  accepted: boolean
  expires_at: Date | string
}

export type InviteConflict = { ok: true } | { ok: false; reason: string }

export function resolveInviteConflict(
  existing: ExistingInvite | null,
  now: Date
): InviteConflict {
  if (!existing) {
    return { ok: true }
  }

  if (existing.accepted) {
    // By the time this runs, the caller has already checked for a live
    // `user` row with this email and found none — so an accepted invite
    // here means the account was created and later removed (soft-deleted
    // or hard-deleted), not that a live user exists right now.
    return {
      ok: false,
      reason:
        "An invite for this email was already accepted. Remove the old invite record in the Medusa admin before re-inviting.",
    }
  }

  const expiresAt = new Date(existing.expires_at)
  if (expiresAt.getTime() > now.getTime()) {
    return { ok: false, reason: "An invite for this email is already pending." }
  }

  return {
    ok: false,
    reason:
      "An invite for this email exists but has expired. Resend or delete it in the Medusa admin (Settings → Team) before creating a new one.",
  }
}
