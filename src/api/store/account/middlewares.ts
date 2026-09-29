import {
  authenticate,
  MiddlewareRoute,
  validateAndTransformBody,
} from "@medusajs/framework/http";
import { z } from "zod";
import { createRateLimiter } from "../../utils/rate-limit";

/**
 * Authenticated account-security routes: password-changed notice, change
 * password, change email, delete account. All require a live customer bearer token; the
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

/** Body for POST /store/account/password. The 8-char floor matches the
 *  storefront's signup/reset forms; Medusa itself enforces no policy. */
export const MIN_PASSWORD_LENGTH = 8;
export const ChangePasswordSchema = z.object({
  current_password: z.string().min(1),
  new_password: z.string().min(MIN_PASSWORD_LENGTH).max(200),
});
export type ChangePasswordSchema = z.infer<typeof ChangePasswordSchema>;

/** Body for POST /store/account/set-password (Google-only accounts). */
export const SetPasswordSchema = z.object({
  password: z.string().min(MIN_PASSWORD_LENGTH).max(200),
});
export type SetPasswordSchema = z.infer<typeof SetPasswordSchema>;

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
    matcher: "/store/account/password",
    method: "POST",
    middlewares: [
      accountSecurityRateLimit,
      authenticate("customer", ["bearer"]),
      validateAndTransformBody(ChangePasswordSchema),
    ],
  },
  {
    matcher: "/store/account/set-password",
    method: "POST",
    middlewares: [
      accountSecurityRateLimit,
      authenticate("customer", ["bearer"]),
      validateAndTransformBody(SetPasswordSchema),
    ],
  },
  {
    matcher: "/store/account/sign-in-methods",
    method: "GET",
    middlewares: [authenticate("customer", ["bearer"])],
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
