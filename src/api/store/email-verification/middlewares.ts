import {
  MiddlewareRoute,
  validateAndTransformBody,
} from "@medusajs/framework/http";
import { z } from "zod";
import { createRateLimiter } from "../../utils/rate-limit";

/**
 * Public email-verification routes. All three are unauthenticated (the user
 * being locked out of login is the whole point), so each is rate-limited and
 * none of them may reveal whether an email has an account:
 *   request — always answers { sent: true } (anti-enumeration);
 *   confirm — the token itself is the proof;
 *   status  — gated behind the order_number + email shared secret, the same
 *             lock as guest order-lookup.
 */

export const RequestVerificationSchema = z.object({
  email: z.string().email(),
});
export type RequestVerificationSchema = z.infer<
  typeof RequestVerificationSchema
>;

export const ConfirmVerificationSchema = z.object({
  email: z.string().email(),
  token: z.string().min(16).max(512),
});
export type ConfirmVerificationSchema = z.infer<
  typeof ConfirmVerificationSchema
>;

export const VerificationStatusSchema = z.object({
  email: z.string().email(),
  order_number: z.string().min(1),
});
export type VerificationStatusSchema = z.infer<typeof VerificationStatusSchema>;

const emailKey = (req: { body?: unknown }) => {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  return typeof email === "string" ? email.trim().toLowerCase() : "";
};

/** One link per email per minute — the resend cooldown — with an IP ceiling
 *  for attackers rotating emails to burn email spend. */
const requestVerificationRateLimit = createRateLimiter({
  name: "email-verification-request",
  windowMs: 60 * 1000,
  max: 1,
  maxPerTrusted: 20,
  key: emailKey,
});

/** Token guessing is hopeless (256-bit), but cap it anyway. */
const confirmVerificationRateLimit = createRateLimiter({
  name: "email-verification-confirm",
  windowMs: 15 * 60 * 1000,
  max: 10,
  maxPerTrusted: 100,
  key: emailKey,
});

const verificationStatusRateLimit = createRateLimiter({
  name: "email-verification-status",
  windowMs: 15 * 60 * 1000,
  max: 20,
  maxPerTrusted: 200,
  key: emailKey,
});

export const emailVerificationMiddlewares: MiddlewareRoute[] = [
  {
    matcher: "/store/email-verification/request",
    method: "POST",
    middlewares: [
      requestVerificationRateLimit,
      validateAndTransformBody(RequestVerificationSchema),
    ],
  },
  {
    matcher: "/store/email-verification/confirm",
    method: "POST",
    middlewares: [
      confirmVerificationRateLimit,
      validateAndTransformBody(ConfirmVerificationSchema),
    ],
  },
  {
    matcher: "/store/email-verification/status",
    method: "POST",
    middlewares: [
      verificationStatusRateLimit,
      validateAndTransformBody(VerificationStatusSchema),
    ],
  },
];
