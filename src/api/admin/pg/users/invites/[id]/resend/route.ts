import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { refreshInviteTokensWorkflow } from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../../../helpers"
import { roleAtLeast } from "../../../../roles"

/**
 * Resend a pending invite. Super-admin only, same gate as creating one.
 *
 * `refreshInviteTokensWorkflow` issues a NEW token and a new expiry, then
 * emits `invite.resent` — which `subscribers/invite-email.ts` turns into the
 * actual email. Both halves matter: without the refresh an expired invite
 * would be re-sent still expired, and without the subscriber the click would
 * report success and deliver nothing (which is exactly what "Send Invite" did
 * before 2026-08-02 — see that subscriber's header).
 *
 * ⚠ Resending INVALIDATES the previous link. That is the correct behaviour for
 * a credential, and the email says so, but it means "resend" is not a free
 * action — if the invitee already had the first mail open, their link stops
 * working. Not hidden from the operator: the portal's confirm copy says it.
 *
 * ⚠ The refreshed token is deliberately NOT in the response. It is a
 * credential; the email is the only place it may appear.
 */
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role: actorRole } = await resolveActorRole(req)
  if (!roleAtLeast(actorRole, "super-admin")) {
    res.status(403).json({ message: "Only a super admin can resend invites." })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: invites } = await query.graph({
    entity: "invite",
    filters: { id: req.params.id },
    fields: ["id", "email", "accepted"],
  })
  const invite = invites?.[0]

  if (!invite) {
    res.status(404).json({ message: "Invite not found." })
    return
  }

  if (invite.accepted) {
    res.status(409).json({
      message:
        "This invite has already been accepted and the account exists. Send them a password reset instead.",
    })
    return
  }

  const { result } = await refreshInviteTokensWorkflow(req.scope).run({
    input: { invite_ids: [invite.id] },
  })
  const refreshed = Array.isArray(result) ? result[0] : result

  res.json({
    id: invite.id,
    email: invite.email,
    // The new expiry IS safe to return — it's a date, not a credential, and
    // the portal shows it beside the invite so the operator can see the
    // resend actually extended the window.
    expires_at: (refreshed as { expires_at?: unknown })?.expires_at ?? null,
    resent: true,
  })
}
