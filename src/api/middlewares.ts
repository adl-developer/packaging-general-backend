import {
  authenticate,
  defineMiddlewares,
  errorHandler,
  validateAndTransformBody,
  validateAndTransformQuery,
  type MedusaNextFunction,
  type MedusaRequest,
  type MedusaResponse,
} from "@medusajs/framework/http";
import { StoreGetCartsCart } from "@medusajs/medusa/api/store/carts/validators";
import { retrieveTransformQueryConfig } from "@medusajs/medusa/api/store/carts/query-config";
import * as Sentry from "@sentry/node";
import { DeliveryBody } from "./store/carts/[id]/delivery/validators";
import { accountMiddlewares } from "./store/account/middlewares";
import { emailVerificationMiddlewares } from "./store/email-verification/middlewares";
import { feedbackMiddlewares } from "./store/feedback/middlewares";
import { restockRequestMiddlewares } from "./store/restock-request/middlewares";
import { orderCompletionFailedMiddlewares } from "./store/order-completion-failed/middlewares";
import { orderLookupMiddlewares } from "./store/order-lookup/middlewares";
import { mergeStoreMetadataMiddlewares } from "./utils/merge-store-metadata";
import { revalidatePromotionsMiddlewares } from "./utils/revalidate-promotions";
import {
  customerSignupGuardMiddlewares,
  staffProviderGuardMiddlewares,
} from "./utils/auth-provider-guards";
import { protectCustomerMetadataMiddlewares } from "./utils/protect-customer-metadata";
import { archivedVariantGuardMiddlewares } from "./utils/archived-variant-guard";
import { paymentProviderGuardMiddlewares } from "./utils/payment-provider-guard";
import { ordersPausedGuardMiddlewares } from "./utils/orders-paused-guard";
import { minimumQuantityGuardMiddlewares } from "./utils/minimum-quantity-guard";
import { createRateLimiter } from "./utils/rate-limit";
import { rejectRevokedTokens } from "./utils/token-denylist";
import { staffOnlyIdentityGuardMiddlewares } from "./utils/staff-only-identity-guard";
import { shouldReportToSentry } from "../utils/sentry-filter";

// Wrap Medusa's default error handler so unhandled API errors are reported to
// Sentry (minus routine client refusals, see utils/sentry-filter.ts), then
// handled exactly as before. captureException is a no-op when
// Sentry isn't initialized (no SENTRY_DSN), so this is safe in dev/CI too.
const originalErrorHandler = errorHandler();

/**
 * Brute-force protection for customer credential endpoints (Medusa core ships
 * none). Strict bucket keys on the submitted email — login attempts arrive
 * from the storefront host's egress IP, so the email is what separates a real
 * user from a credential-stuffing run against one account. The per-IP ceiling
 * catches direct attackers rotating emails.
 */
const authRateLimit = createRateLimiter({
  name: "auth",
  windowMs: 15 * 60 * 1000,
  max: 10,
  maxPerTrusted: 100,
  key: (req) => {
    const email = (req.body as { email?: unknown } | undefined)?.email;
    return typeof email === "string" ? email.trim().toLowerCase() : "";
  },
});

/**
 * Password-reset request throttle. Keyed per identifier (email) so one account
 * can't be flooded with reset emails, with a per-IP ceiling for attackers
 * rotating the identifier. The route itself returns 201 regardless of whether
 * the email exists (anti-enumeration), so this also caps reset-email spend.
 */
const resetRequestRateLimit = createRateLimiter({
  name: "auth-reset",
  windowMs: 15 * 60 * 1000,
  max: 5,
  maxPerTrusted: 50,
  key: (req) => {
    const identifier = (req.body as { identifier?: unknown } | undefined)
      ?.identifier
    return typeof identifier === "string" ? identifier.trim().toLowerCase() : ""
  },
})

/**
 * Shipping-option quotes. A calculated option (the Yango provider) turns each
 * listing into a paid-for upstream call, and the endpoint is anonymous — a
 * script rotating cart ids could run up Yango traffic for free. Keyed per
 * cart (storefront users share one egress IP); the per-IP ceiling catches
 * cart-id rotation. Generous for real checkouts: the storefront lists options
 * ONCE per address save. Latent today (prod's only option is flat-priced),
 * armed for the day a Yango option is added (review 2026-09-04).
 */
const shippingQuoteRateLimit = createRateLimiter({
  name: "shipping-quote",
  windowMs: 5 * 60 * 1000,
  max: 30,
  maxPerTrusted: 600,
  key: (req) => {
    const fromQuery = req.query?.cart_id
    const fromBody = (req.body as { cart_id?: unknown } | undefined)?.cart_id
    const value = fromQuery ?? fromBody
    return typeof value === "string" ? value.trim() : ""
  },
})

/**
 * The one-request delivery step (`POST /store/carts/:id/delivery`) prices the
 * calculated option like the two routes above do, so it gets the same quote
 * rate limit, keyed on the cart id in the path.
 */
const deliveryRateLimit = createRateLimiter({
  name: "delivery-step",
  windowMs: 5 * 60 * 1000,
  max: 30,
  maxPerTrusted: 600,
  key: (req) => {
    const m = /\/store\/carts\/([^/]+)\/delivery/.exec(req.originalUrl ?? req.url ?? "")
    return m?.[1] ?? ""
  },
})

/**
 * Paystack reference → order lookup (`GET /store/paystack/orders/:reference`).
 * The storefront calls it a few times per checkout at most. Keyed on the
 * reference; the per-IP ceiling is what stops someone guessing references.
 */
const paystackOrderRateLimit = createRateLimiter({
  name: "paystack-order",
  windowMs: 5 * 60 * 1000,
  max: 10,
  maxPerTrusted: 300,
  key: (req) => {
    const m = /\/store\/paystack\/orders\/([^/?]+)/.exec(req.originalUrl ?? req.url ?? "")
    return m?.[1] ?? ""
  },
})

/**
 * Promotion-code kind lookup (`GET /store/promo-code-kind?code=`). Checkout
 * calls it only when a code it applied was dropped, so a real customer makes
 * one or two calls. Keyed on the code; the per-IP ceiling is what stops
 * someone sweeping codes through it.
 */
const promoCodeKindRateLimit = createRateLimiter({
  name: "promo-code-kind",
  windowMs: 5 * 60 * 1000,
  max: 20,
  maxPerTrusted: 300,
  key: (req) => {
    const value = req.query?.code
    return typeof value === "string" ? value.trim().toUpperCase() : ""
  },
})

export default defineMiddlewares({
  routes: [
    {
      matcher: "/store/paystack/orders/:reference",
      method: "GET",
      middlewares: [paystackOrderRateLimit],
    },
    {
      matcher: "/store/promo-code-kind",
      method: "GET",
      middlewares: [promoCodeKindRateLimit],
    },
    {
      matcher: "/store/shipping-options",
      method: "GET",
      middlewares: [shippingQuoteRateLimit],
    },
    {
      matcher: "/store/shipping-options/:id/calculate",
      method: "POST",
      middlewares: [shippingQuoteRateLimit],
    },
    // Custom cart routes that answer with a cart: reuse Medusa's own store
    // cart query config so `?fields=` (incl. `*relation` / `+field`) and the
    // default field set behave exactly like `GET /store/carts/:id`.
    {
      matcher: "/store/carts/:id/sync",
      method: "POST",
      middlewares: [
        validateAndTransformQuery(StoreGetCartsCart, retrieveTransformQueryConfig),
      ],
    },
    {
      matcher: "/store/carts/:id/delivery",
      method: "POST",
      middlewares: [
        deliveryRateLimit,
        validateAndTransformBody(DeliveryBody),
        validateAndTransformQuery(StoreGetCartsCart, retrieveTransformQueryConfig),
      ],
    },
    // Logout revocation: a denylisted JWT must die everywhere it could be
    // used — every store route and the auth routes that could mint a fresh
    // token from it (e.g. /auth/token/refresh). No-op for anonymous traffic.
    {
      matcher: "/store/*",
      middlewares: [rejectRevokedTokens],
    },
    {
      matcher: "/auth/*",
      middlewares: [rejectRevokedTokens],
    },
    // Only a token that still VERIFIES may be revoked (prevents denylist
    // stuffing with garbage); the handler then denylists the presented JWT.
    {
      matcher: "/store/auth/revoke",
      method: "POST",
      middlewares: [authenticate("customer", ["bearer"])],
    },
    // Google sign-in: the callback's token has no customer yet, hence
    // allowUnregistered (same as Medusa's own POST /store/customers).
    {
      matcher: "/store/auth/google/complete",
      method: "POST",
      middlewares: [
        authenticate("customer", ["bearer"], { allowUnregistered: true }),
      ],
    },
    // Account-security metadata (email_verified …) is server-only.
    ...protectCustomerMetadataMiddlewares,
    // Archived variants (2026-10-05) can't be added to a cart.
    ...archivedVariantGuardMiddlewares,
    // Only Paystack may pay for a cart; Medusa's no-payment provider made
    // unpaid orders possible (2026-10-15, see payment-provider-guard.ts).
    ...paymentProviderGuardMiddlewares,
    // No new payment sessions while orders are paused (2026-10-16).
    ...ordersPausedGuardMiddlewares,
    // No payment while a line is below its product's minimum (2026-11-13).
    ...minimumQuantityGuardMiddlewares,
    // Google customers are created only by /store/auth/google/complete, and
    // staff never get a Google login (see auth-provider-guards.ts).
    ...customerSignupGuardMiddlewares,
    ...staffProviderGuardMiddlewares,
    ...orderLookupMiddlewares,
    ...orderCompletionFailedMiddlewares,
    ...accountMiddlewares,
    ...emailVerificationMiddlewares,
    ...feedbackMiddlewares,
    ...restockRequestMiddlewares,
    ...revalidatePromotionsMiddlewares,
    // Medusa's store update REPLACES metadata; make it a merge (see file).
    ...mergeStoreMetadataMiddlewares,
    {
      matcher: "/auth/customer/emailpass",
      method: "POST",
      middlewares: [authRateLimit],
    },
    {
      matcher: "/auth/customer/emailpass/register",
      method: "POST",
      middlewares: [authRateLimit],
    },
    {
      matcher: "/auth/customer/emailpass/reset-password",
      method: "POST",
      middlewares: [resetRequestRateLimit],
    },
    // Admin emails are admin-only: no storefront sign-in or reset for a
    // staff-only login (see staff-only-identity-guard.ts). After the rate
    // limits so refused attempts still count.
    ...staffOnlyIdentityGuardMiddlewares,
  ],
  errorHandler: (
    error: unknown,
    req: MedusaRequest,
    res: MedusaResponse,
    next: MedusaNextFunction
  ) => {
    // Routine client refusals (wrong password, not found, validation) stay out
    // of Sentry so real failures stand out — see utils/sentry-filter.ts.
    if (shouldReportToSentry(error, req.originalUrl ?? req.path)) {
      Sentry.captureException(error);
    }
    return originalErrorHandler(error, req, res, next);
  },
});
