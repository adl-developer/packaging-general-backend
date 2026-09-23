import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { deleteInvitesWorkflow } from "@medusajs/medusa/core-flows"
import { resolveActorRole } from "../../../helpers"
import { roleAtLeast } from "../../../roles"

/**
 * Revoke a pending invite. Super-admin only, same gate as creating one.
 *
 * This is a real security control, not tidying: an unaccepted invite is a live
 * credential — its token grants whoever holds it an admin account at the role
 * it was issued for. Without a revoke, a mistyped address or an offer that
 * fell through leaves that token valid until it expires, with the only remedy
 * being direct database access.
 *
 * ⚠ Route path note: this sits under `users/invites/[id]` while `users/[id]`
 * also exists. Medusa's route sorter orders `static` ahead of `params`
 * (`@medusajs/framework/dist/http/routes-sorter.js`, default
 * `["global","wildcard","regex","static","params"]`), so `/users/invites/...`
 * can never be swallowed by `/users/:id`.
 */
export async function DELETE(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { role: actorRole } = await resolveActorRole(req)
  if (!roleAtLeast(actorRole, "super-admin")) {
    res.status(403).json({ message: "Only a super admin can revoke invites." })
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

  // An accepted invite is spent — the account already exists, so deleting the
  // row would revoke nothing while reading, to the operator, exactly like
  // revoking access. Point them at the action that actually does that.
  if (invite.accepted) {
    res.status(409).json({
      message:
        "This invite has already been accepted and the account exists. Remove the user instead.",
    })
    return
  }

  await deleteInvitesWorkflow(req.scope).run({ input: { ids: [invite.id] } })

  res.json({ id: invite.id, deleted: true })
}
