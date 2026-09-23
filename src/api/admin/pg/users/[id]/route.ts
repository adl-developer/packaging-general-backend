import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  removeUserAccountWorkflow,
  updateUsersWorkflow,
} from "@medusajs/medusa/core-flows"
import { z } from "zod"
import { resolveActorRole } from "../../helpers"
import {
  countOtherSuperAdmins,
  parseSuperAdminEmails,
  resolveRole,
  roleAtLeast,
} from "../../roles"

/**
 * Edit and remove a portal user. Super-admin only, both verbs.
 *
 * ⚠ This is the REAL permission boundary. `portal-tabs.tsx` hiding the Users
 * tab is usability, not access control — anyone who reaches these routes with
 * a valid admin token gets checked here or not at all.
 *
 * Sibling of `./role/route.ts`, which owns the one field deliberately NOT
 * editable through PATCH below (see the `role` rejection).
 *
 * Staff counts are small; SCAN_CAP mirrors `../route.ts`.
 */
const STAFF_SCAN_CAP = 500

/**
 * ⚠ `email` is NOT editable, and this is a refusal rather than an omission.
 *
 * A Medusa user's `email` column is NOT the login credential. The credential
 * lives on the auth identity's `emailpass` provider record, keyed by its own
 * copy of the address. Writing `user.email` alone changes the name on the
 * account without changing what the person types to sign in — the portal
 * would then show one address while login only accepts another, with no error
 * anywhere to explain it. Doing it properly means migrating the provider
 * identity too (and deciding what happens to a half-migrated account), which
 * is a real piece of work, not a field on this form.
 *
 * Rejected loudly instead of silently stripped: a caller sending `email` here
 * believes it will apply, and a 400 is the only honest answer.
 */
const bodySchema = z
  .object({
    first_name: z.string().trim().max(100).optional(),
    last_name: z.string().trim().max(100).optional(),
  })
  .strict()

export async function PATCH(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const body = (req.body ?? {}) as Record<string, unknown>

  if ("email" in body) {
    res.status(400).json({
      message:
        "A user's email can't be changed here because it is their sign-in identity. Remove the account and invite the new address instead.",
    })
    return
  }
  if ("role" in body) {
    res.status(400).json({
      message: "Use PATCH /admin/pg/users/:id/role to change a user's role.",
    })
    return
  }

  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    res.status(400).json({
      message: "Only first_name and last_name can be updated, as short strings.",
    })
    return
  }

  const { first_name, last_name } = parsed.data
  if (first_name === undefined && last_name === undefined) {
    res.status(400).json({ message: "Nothing to update." })
    return
  }

  const { role: actorRole } = await resolveActorRole(req)
  if (!roleAtLeast(actorRole, "super-admin")) {
    res.status(403).json({ message: "Only a super admin can edit users." })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data: targets } = await query.graph({
    entity: "user",
    filters: { id: req.params.id },
    fields: ["id"],
  })
  if (!targets?.[0]) {
    res.status(404).json({ message: "User not found." })
    return
  }

  // Only the keys actually sent are written — omitting a field must leave it
  // alone, not blank it. An explicitly-sent empty string DOES clear the name,
  // which is a legitimate edit (a one-name user), unlike the metadata case
  // where "" is the only way to delete a key.
  await updateUsersWorkflow(req.scope).run({
    input: {
      updates: [
        {
          id: req.params.id,
          ...(first_name === undefined ? {} : { first_name }),
          ...(last_name === undefined ? {} : { last_name }),
        },
      ],
    },
  })

  const { data: updated } = await query.graph({
    entity: "user",
    filters: { id: req.params.id },
    fields: ["id", "first_name", "last_name", "email"],
  })
  const user = updated?.[0]

  res.json({
    id: req.params.id,
    first_name: user?.first_name ?? null,
    last_name: user?.last_name ?? null,
    name:
      [user?.first_name, user?.last_name].filter(Boolean).join(" ") ||
      user?.email ||
      "Unnamed user",
  })
}

/**
 * Remove a user's access entirely.
 *
 * ⚠ Uses `removeUserAccountWorkflow`, NOT `deleteUsersWorkflow`. The latter
 * deletes the user row but leaves the auth identity's `app_metadata.user_id`
 * pointing at it — Medusa's own doc comment on that workflow says the caller
 * must unlink it separately. Skipping that would leave a dangling credential,
 * which on a route whose entire purpose is revoking access is the one bug that
 * matters. `removeUserAccountWorkflow` does both.
 *
 * ⚠ There is no "suspend" alternative here, deliberately. Medusa users have no
 * active/disabled flag, and a `metadata.suspended` flag would be enforced by
 * nothing — the person would still authenticate against the Medusa admin API
 * and every other admin surface, while the portal displayed them as suspended.
 * That is security theatre, which this project's own rules forbid. Removal is
 * the only revoke that is real.
 */
export async function DELETE(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) {
  const { actor, role: actorRole } = await resolveActorRole(req)

  if (!roleAtLeast(actorRole, "super-admin")) {
    res.status(403).json({ message: "Only a super admin can remove users." })
    return
  }

  const targetId = req.params.id

  // Removing yourself is never what the operator meant, and it can't be
  // undone by anyone (you lose the very role that would let you fix it).
  if (actor.id && actor.id === targetId) {
    res.status(400).json({
      message:
        "You can't remove your own account. Ask another super admin to do it.",
    })
    return
  }

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const superAdminEmails = parseSuperAdminEmails(process.env.SUPER_ADMIN_EMAILS)

  const { data: targets } = await query.graph({
    entity: "user",
    filters: { id: targetId },
    fields: ["id", "email", "metadata"],
  })
  const target = targets?.[0]
  if (!target) {
    res.status(404).json({ message: "User not found." })
    return
  }

  const targetRole = resolveRole(
    target.email ?? null,
    (target.metadata as Record<string, unknown> | null) ?? null,
    superAdminEmails
  )

  // Only an actual super-admin removal can zero the pool, so the scan is
  // skipped entirely for everyone else.
  if (targetRole === "super-admin") {
    const { data: allUsers } = await query.graph({
      entity: "user",
      fields: ["id", "email", "metadata"],
      pagination: { skip: 0, take: STAFF_SCAN_CAP },
    })

    // ⚠ Counted by EFFECTIVE role (metadata OR SUPER_ADMIN_EMAILS), unlike
    // the role route's metadata-only check — see `countOtherSuperAdmins`'s
    // doc comment for why deletion needs the stricter question.
    if (countOtherSuperAdmins(allUsers, targetId, superAdminEmails) <= 0) {
      res.status(400).json({
        message:
          "This is the last super admin. Removing them would leave nobody able to manage the team. Promote another user to super admin first.",
      })
      return
    }
  }

  await removeUserAccountWorkflow(req.scope).run({
    input: { userId: targetId },
  })

  res.json({ id: targetId, deleted: true })
}
