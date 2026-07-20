import {
  authenticate,
  MiddlewareRoute,
  validateAndTransformBody,
} from "@medusajs/framework/http";
import { z } from "zod";
import { createRateLimiter } from "../../utils/rate-limit";

/**
 * Authenticated account-security routes: password-changed notice, change
 * email, delete account. All require a live customer bearer token; the
 * sensitive mutations additionally re-verify the current password in the
 * route handler (a stolen session alone can't change the login email or
 * delete the account without the password).
 */

/** Body for POST /store/account/email. */
export const ChangeEmailSchema = z.object({
  new_email: z.string().email(),
  password: z.string().min(1),
});
export type ChangeEmailSchema = z.infer<typeof ChangeEmailSchema>;

/** Body for DELETE /store/account. */
export const DeleteAccountSchema = z.object({
  password: z.string().min(1),
});
export type DeleteAccountSchema = z.infer<typeof DeleteAccountSchema>;

/**
 * Keyed on the bearer token: all storefront traffic shares the host's egress
 * IP, so the token is what separates one customer from another. Tight cap —
 * these are rare, deliberate actions (and wrong-password retries).
 */
const accountSecurityRateLimit = createRateLimiter({
  name: "account-security",
  windowMs: 15 * 60 * 1000,
  max: 10,
  maxPerTrusted: 100,
  key: (req) => String(req.headers.authorization || ""),
});

export const accountMiddlewares: MiddlewareRoute[] = [
  {
    matcher: "/store/account/password-changed-notice",
    method: "POST",
    middlewares: [
      accountSecurityRateLimit,
      authenticate("customer", ["bearer"]),
    ],
  },
  {
    matcher: "/store/account/email",
    method: "POST",
    middlewares: [
      accountSecurityRateLimit,
      authenticate("customer", ["bearer"]),
      validateAndTransformBody(ChangeEmailSchema),
    ],
  },
  {
    matcher: "/store/account",
    method: "DELETE",
    middlewares: [
      accountSecurityRateLimit,
      authenticate("customer", ["bearer"]),
      validateAndTransformBody(DeleteAccountSchema),
    ],
  },
];
