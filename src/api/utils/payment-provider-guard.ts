import { timingSafeEqual } from "node:crypto"
import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

/**
 * Only Paystack may pay for a store cart (2026-10-15, security fix).
 *
 * ⚠ Medusa always registers its no-payment provider `pp_system_default`, and
 * neither `POST /store/payment-collections/:id/payment-sessions` nor
 * `createPaymentSessionsWorkflow` checks the provider against the region. So
 * with the Ghana region set to Paystack only, any client holding the public
 * publishable key could still pay with `pp_system_default` and complete a
 * real, UNPAID order. Reproduced locally; never exploited on prod (every
 * payment ever recorded is `pp_paystack`). Taking the provider off the region
 * changes nothing; this guard is the boundary.
 *
 * The storefront only ever uses Paystack (`lib/actions/checkout.ts`).
 *
 * Test bypass: `pp_system_default` is accepted ONLY when the request carries
 * `x-pg-test-payment` equal to the `PG_TEST_PAYMENT_SECRET` env var (>= 24
 * chars). Unset on Render = always refused. Set it for a supervised live test,
 * then unset it.
 */

export const STORE_PAYMENT_PROVIDERS = ["pp_paystack"] as const
export const TEST_PAYMENT_PROVIDER = "pp_system_default"
export const TEST_PAYMENT_HEADER = "x-pg-test-payment"
const MIN_SECRET_LENGTH = 24
const REFUSED = "This payment method is not available."

export function isPaymentProviderAllowed(
  providerId: unknown,
  headerValue: string | undefined,
  secret: string | undefined
): boolean {
  if (typeof providerId !== "string") return false
  if ((STORE_PAYMENT_PROVIDERS as readonly string[]).includes(providerId)) return true
  if (providerId !== TEST_PAYMENT_PROVIDER) return false
  const want = secret?.trim() ?? ""
  if (want.length < MIN_SECRET_LENGTH || typeof headerValue !== "string") return false
  const a = Buffer.from(headerValue)
  const b = Buffer.from(want)
  return a.length === b.length && timingSafeEqual(a, b)
}

function testHeader(req: MedusaRequest): string | undefined {
  const v = req.headers?.[TEST_PAYMENT_HEADER]
  return Array.isArray(v) ? v[0] : v
}

/** The real gate: no lookup, so it cannot fail open. */
export function rejectUnlistedPaymentSession(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const providerId = (req.body as { provider_id?: unknown } | undefined)?.provider_id
  if (!isPaymentProviderAllowed(providerId, testHeader(req), process.env.PG_TEST_PAYMENT_SECRET)) {
    res.status(400).json({ type: "not_allowed", message: REFUSED })
    return
  }
  next()
}

/**
 * Backstop at cart completion, for a session created before the gate existed.
 * Fails OPEN on a lookup error: the storefront's Paystack callback completes
 * the cart AFTER the customer has paid, and a database blip must not turn a
 * paid checkout into a failed one. The session gate above is what holds.
 */
export async function rejectUnlistedPaymentOnComplete(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  try {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "cart",
      fields: ["id", "payment_collection.payment_sessions.provider_id"],
      filters: { id: req.params.id },
    })
    const sessions =
      (data[0] as { payment_collection?: { payment_sessions?: { provider_id?: string }[] } } | undefined)
        ?.payment_collection?.payment_sessions ?? []
    const header = testHeader(req)
    const secret = process.env.PG_TEST_PAYMENT_SECRET
    if (sessions.some((s) => !isPaymentProviderAllowed(s?.provider_id, header, secret))) {
      res.status(400).json({ type: "not_allowed", message: REFUSED })
      return
    }
  } catch {
    // Fail open — see the header.
  }
  next()
}

export const paymentProviderGuardMiddlewares = [
  {
    matcher: "/store/payment-collections/:id/payment-sessions",
    method: "POST" as const,
    middlewares: [rejectUnlistedPaymentSession],
  },
  {
    matcher: "/store/carts/:id/complete",
    method: "POST" as const,
    middlewares: [rejectUnlistedPaymentOnComplete],
  },
]
