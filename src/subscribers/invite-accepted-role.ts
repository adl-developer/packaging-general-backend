import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import type { IUserModuleService } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { decideInviteRole } from "../utils/invite-role"

/**
 * Carry the invited portal role onto the user that accepting the invite
 * created.
 *
 * Medusa's `acceptInviteWorkflow` reads roles from the feature-flagged RBAC
 * module link, not from `invite.metadata`, and that module is not enabled
 * here — so the role chosen in the Users screen would otherwise evaporate at
 * signup and the new user would resolve to the lowest privilege with no
 * signal. See `utils/invite-role.ts` for the full reasoning.
 *
 * Event name confirmed from source, not guessed:
 * `@medusajs/core-flows/dist/invite/workflows/accept-invite.js` emits
 * `InviteWorkflowEvents.ACCEPTED`, defined as the literal `"invite.accepted"`
 * in `@medusajs/utils/dist/core-flows/events.js`, with the payload `{ id }`
 * where `id` is the INVITE id (not the user id).
 *
 * ⚠ The same workflow soft-deletes the invite in parallel with emitting this
 * event, so the invite MUST be read with `withDeleted: true` — a plain lookup
 * finds nothing and the role is silently dropped all over again.
 */
export default async function inviteAcceptedRoleHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  try {
    const userService = container.resolve<IUserModuleService>(Modules.USER)
    const query = container.resolve(ContainerRegistrationKeys.QUERY)

    const [invite] = await userService.listInvites(
      { id: data.id },
      { withDeleted: true, take: 1 }
    )
    if (!invite?.email) {
      logger.warn?.(
        `[invite-accepted-role] invite ${data.id} not found (or has no email) — role not applied`
      )
      return
    }

    const inviteEmail = invite.email
    const { data: users } = await query.graph({
      entity: "user",
      filters: { email: inviteEmail },
      fields: ["id", "email", "metadata"],
    })
    // Case-insensitive fallback: this route lowercases invite emails, but the
    // signup form supplies its own `user.email`, so the stored user address
    // can differ in case from the invite's. Staff counts are tiny — a scan is
    // cheaper than losing the role.
    const fallback = users?.[0]
      ? undefined
      : (
          await query.graph({
            entity: "user",
            fields: ["id", "email", "metadata"],
            pagination: { skip: 0, take: 500 },
          })
        ).data?.find(
          (u) =>
            typeof u.email === "string" &&
            u.email.toLowerCase() === inviteEmail.toLowerCase()
        )
    const user = users?.[0] ?? fallback

    if (!user) {
      logger.warn?.(
        `[invite-accepted-role] no user found for accepted invite ${data.id} — role not applied`
      )
      return
    }

    const existingMetadata =
      (user.metadata as Record<string, unknown> | null) ?? null
    const decision = decideInviteRole(
      (invite.metadata as Record<string, unknown> | null) ?? null,
      existingMetadata
    )
    if (!decision.write) {
      logger.info?.(
        `[invite-accepted-role] no role written for user ${user.id} (${decision.reason})`
      )
      return
    }

    // Spread the existing metadata explicitly rather than relying on Medusa's
    // `mergeMetadata`, and write the role as an exact string — a JS `delete`
    // through that merge is a silent no-op, so key handling here is always
    // explicit.
    await userService.updateUsers({
      id: user.id,
      metadata: { ...(existingMetadata ?? {}), role: decision.role },
    })

    logger.info?.(
      `[invite-accepted-role] applied invited role "${decision.role}" to user ${user.id}`
    )
  } catch (e) {
    // Never throw out of a subscriber: the user account itself was created
    // successfully, and the role failing to apply must not look like a failed
    // signup. It fails closed (lowest privilege) and is recoverable from the
    // Users screen.
    logger.warn?.(
      `[invite-accepted-role] failed for invite ${data.id}: ${
        (e as Error).message
      }`
    )
  }
}

export const config: SubscriberConfig = {
  event: "invite.accepted",
}
