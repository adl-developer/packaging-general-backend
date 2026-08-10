/**
 * Links into the standalone admin portal (`ADMIN_URL`).
 *
 * ⚠ NEVER into Medusa's dashboard at `/app`. The portal replaced it, and no
 * staff-facing email may walk someone back into the old UI — that is why
 * `inviteAcceptUrl` exists at all (it was `${MEDUSA_BACKEND_URL}/app/invite`
 * until 2026-08-10).
 *
 * ⚠ NEVER fall back to `FRONTEND_URL` either. That is the storefront; an
 * admin-facing link pointing there is worse than no link, which is the rule
 * already stated in `backend/CLAUDE.md`.
 *
 * Returns `null` when `ADMIN_URL` is unset or blank, and **every caller must
 * then skip sending** rather than substitute another base. Both current
 * callers (`invite-email`, `password-reset-email`) log a loud warning and
 * return — a silent skip is what made the missing-invite-email bug of
 * 2026-08-02 invisible for months.
 *
 * ⚠ The tokens passed through here are CREDENTIALS. They are encoded into the
 * query string and must never be logged by anything that calls this.
 */
export function adminLink(
  adminUrl: string | undefined | null,
  path: string,
  params?: Record<string, string>
): string | null {
  const base = (adminUrl ?? "").trim().replace(/\/+$/, "")
  if (!base) {
    return null
  }

  const normalisedPath = path.startsWith("/") ? path : `/${path}`
  const query = new URLSearchParams(params ?? {}).toString()

  return query
    ? `${base}${normalisedPath}?${query}`
    : `${base}${normalisedPath}`
}

/**
 * The invitation accept link. An empty token returns `null` rather than a bare
 * `/invite` URL — a link that cannot possibly work should not be sent.
 */
export function inviteAcceptUrl(
  adminUrl: string | undefined | null,
  token: string
): string | null {
  if (!token) {
    return null
  }
  return adminLink(adminUrl, "/invite", { token })
}

/**
 * The staff password-reset link.
 *
 * ⚠ Deliberately carries the TOKEN ONLY — no `email` parameter, unlike the
 * storefront's equivalent link. The reset token is a JWT whose `entity_id` IS
 * the email address, so the portal reads it from the token and the address
 * never appears in a URL that might be logged, forwarded, or sat in a browser
 * history. Same reasoning as the opaque order-tracking links.
 */
export function staffPasswordResetUrl(
  adminUrl: string | undefined | null,
  token: string
): string | null {
  if (!token) {
    return null
  }
  return adminLink(adminUrl, "/reset-password", { token })
}
