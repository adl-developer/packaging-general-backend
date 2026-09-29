import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"

/**
 * Customer metadata keys only the SERVER may write (2026-09-29).
 *
 * Medusa's public `POST /store/customers` (sign-up) and
 * `POST /store/customers/me` (profile update) both accept an arbitrary
 * `metadata` object from the caller. The account-security state lives in
 * metadata, so without this guard:
 *  - an unverified customer could mark themselves verified, and
 *  - someone registering another person's email could create it "verified",
 * which the storefront's sign-in gate, the customer.created subscriber and
 * the Google sign-in linking rule (utils/google-sign-in.ts) all trust. The
 * worst case is account pre-hijacking: the real owner later signs in with
 * Google and is linked into an account whose password the attacker chose.
 *
 * The storefront never sends these keys (sign-up sends only storefront_url;
 * profile updates send no metadata), so refusing them breaks nothing.
 */
export const SERVER_ONLY_CUSTOMER_METADATA = [
  "email_verified",
  "email_verification",
  "signup_method",
  "google_auth_identity_id",
] as const

/** The server-only keys present in a request body's metadata. */
export function serverOnlyKeysIn(body: unknown): string[] {
  const metadata = (body as { metadata?: unknown } | null | undefined)?.metadata
  if (!metadata || typeof metadata !== "object") return []
  return SERVER_ONLY_CUSTOMER_METADATA.filter((k) =>
    Object.prototype.hasOwnProperty.call(metadata, k)
  )
}

export function rejectServerOnlyCustomerMetadata(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const keys = serverOnlyKeysIn(req.body)
  if (keys.length > 0) {
    res.status(400).json({
      type: "invalid_data",
      message: `These metadata fields can't be set: ${keys.join(", ")}`,
    })
    return
  }
  next()
}

export const protectCustomerMetadataMiddlewares = [
  {
    matcher: "/store/customers",
    method: "POST" as const,
    middlewares: [rejectServerOnlyCustomerMetadata],
  },
  {
    matcher: "/store/customers/me",
    method: "POST" as const,
    middlewares: [rejectServerOnlyCustomerMetadata],
  },
]
