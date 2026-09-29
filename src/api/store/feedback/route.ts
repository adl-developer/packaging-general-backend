import { promises as fs } from "node:fs"
import path from "node:path"
import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { EMAIL_MODULE } from "../../../modules/email"
import EmailModuleService from "../../../modules/email/service"
import { renderFeedbackEmail } from "../../../modules/email/templates/feedback"
import { feedbackHeadline, feedbackRecipients, type FeedbackBody } from "./validators"

/**
 * POST /store/feedback  { title?, message, context?, reporter?, contact? }
 *
 * The storefront's floating feedback button. One email per submission to the
 * team addresses in `feedbackRecipients()`, with the captured application
 * state rendered for debugging. Reply-To is the email the reporter typed,
 * else their signed-in account's, so a reply from the inbox reaches them.
 *
 * Public route (guests can report too), rate-limited in middlewares.ts. The
 * body is validated by `FeedbackBodySchema`, which also caps the context size.
 *
 * Response:
 *   200 { sent: true }                  — delivered to the transport
 *   200 { sent: false, outbox: <path> } — DEV ONLY (NODE_ENV !== production):
 *        the message was not delivered — no transport configured, or the
 *        transport refused it (the local SendGrid key ran out of credits on
 *        2026-09-22) — so the rendered email was written to `.feedback-outbox/`
 *        instead, with the delivery error recorded in the .json, so the
 *        content can be inspected locally (user decision 2026-09-22)
 *   503                                  — production and the message was not
 *        delivered; the storefront tells the customer to try again later
 *        rather than showing a confirmation that is a lie
 */
export async function POST(
  req: MedusaRequest<FeedbackBody>,
  res: MedusaResponse
) {
  const { title, message, context, reporter, contact } = req.validatedBody
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)
  const emailSvc = req.scope.resolve<EmailModuleService>(EMAIL_MODULE)

  // Title is optional (2026-09-29): fall back to the message's first line.
  const headline = feedbackHeadline(title, message)
  const receivedAt = new Date().toISOString()
  const rendered = renderFeedbackEmail({
    title: headline,
    message,
    context: context ?? {},
    reporter: reporter ?? null,
    contact: contact ?? null,
    receivedAt,
  })

  // Reply goes to the address the reporter TYPED first (they may have given
  // a work address), else the signed-in account's.
  const replyTo = contact?.email || reporter?.email

  const outcome = emailSvc.isEnabled()
    ? await emailSvc.send({
        to: feedbackRecipients(),
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        replyTo,
        tag: "storefront-feedback",
      })
    : { sent: false, skipped: true, error: "transport not configured" }

  if (outcome.sent) {
    logger.info?.(`[feedback] sent "${headline}" (${outcome.messageId})`)
    return res.status(200).json({ sent: true })
  }

  if (process.env.NODE_ENV !== "production") {
    const outbox = await writeOutbox(rendered, {
      title: headline,
      message,
      context: context ?? {},
      reporter: reporter ?? null,
      contact: contact ?? null,
      receivedAt,
      deliveryError: outcome.error ?? null,
    })
    logger.warn?.(
      `[feedback] not delivered (${outcome.error}) — wrote "${headline}" to ${outbox} (dev outbox)`
    )
    return res.status(200).json({ sent: false, outbox })
  }

  logger.error?.(`[feedback] could not deliver "${headline}": ${outcome.error}`)
  return res.status(503).json({
    message: "Feedback could not be sent right now. Please try again later.",
  })
}

/** Dev-only fallback: `.feedback-outbox/<timestamp>-<slug>.html` + `.json`
 *  beside the backend's package.json (gitignored). */
async function writeOutbox(
  rendered: { subject: string; html: string; text: string },
  payload: Record<string, unknown>
): Promise<string> {
  const dir = path.join(process.cwd(), ".feedback-outbox")
  await fs.mkdir(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const slug =
    String(payload.title ?? "feedback")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "feedback"
  const base = path.join(dir, `${stamp}-${slug}`)
  await Promise.all([
    fs.writeFile(`${base}.html`, rendered.html, "utf8"),
    fs.writeFile(`${base}.txt`, rendered.text, "utf8"),
    fs.writeFile(`${base}.json`, JSON.stringify(payload, null, 2), "utf8"),
  ])
  return `${base}.html`
}
