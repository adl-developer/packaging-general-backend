import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { EMAIL_MODULE } from "../../../modules/email";
import type EmailModuleService from "../../../modules/email/service";
import { adminAndSuperAdminEmails } from "../../../utils/admin-recipients";
import { OrderCompletionFailedSchema } from "./middlewares";

/**
 * POST /store/order-completion-failed
 *
 * Fired by the storefront's `/checkout/callback` route when a Paystack
 * payment succeeds but the follow-up `cart.complete()` call fails — money
 * taken, no order created (see
 * modules/email/templates/order-completion-failed.ts for the full story).
 * Sole job here is getting a human alerted immediately so they can refund or
 * fulfil manually.
 *
 * This route MUST NOT throw or leak internal error detail back to the
 * caller: the customer is already looking at a broken checkout, and a second
 * failure here would only compound it. Always responds 200 with
 * `{ notified: boolean }` — the storefront should treat `false` as "the
 * customer still needs a generic fallback message", not as a request to
 * retry or surface anything internal.
 */
export async function POST(
  req: MedusaRequest<OrderCompletionFailedSchema>,
  res: MedusaResponse
) {
  let logger: { warn?: Function; error?: Function } | undefined;
  try {
    logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER);
  } catch {
    // Fall through with no logger — still must not throw.
  }

  const body = req.validatedBody;

  try {
    const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE);
    // Every Admin + Super Admin as well as EMAIL_ADMIN_RECIPIENT (2026-10-08).
    // A failed lookup still sends to EMAIL_ADMIN_RECIPIENT.
    let admins: string[] = [];
    try {
      admins = await adminAndSuperAdminEmails(
        req.scope.resolve(ContainerRegistrationKeys.QUERY)
      );
    } catch (err) {
      logger?.warn?.(
        `[order-completion-failed] admin lookup failed, alerting EMAIL_ADMIN_RECIPIENT only: ${
          err instanceof Error ? err.message : err
        }`
      );
    }
    const result = await emailSvc.sendOrderCompletionFailedAlert({
      also_to: admins,
      reference: body.reference,
      cart_id: body.cart_id,
      customer_email: body.customer_email ?? null,
      reason: body.reason ?? null,
      short_items: body.short_items ?? null,
    });

    if (!result.sent) {
      logger?.error?.(
        `[order-completion-failed] alert not sent (reference=${body.reference}, cart=${body.cart_id}): ${result.error ?? "unknown"}`
      );
    }

    return res.json({ notified: !!result.sent });
  } catch (err: any) {
    // The email module is disabled-by-default and its own `send` never
    // throws, but resolving EMAIL_MODULE itself can (module not registered).
    // Never let that compound an already-failed order.
    logger?.error?.(
      `[order-completion-failed] unexpected error (reference=${body?.reference}, cart=${body?.cart_id}): ${err?.message || err}`
    );
    return res.json({ notified: false });
  }
}
