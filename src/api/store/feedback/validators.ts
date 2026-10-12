import { z } from "zod"

/**
 * POST /store/feedback — the storefront's floating feedback button.
 *
 * The body is what the storefront's server action assembles: the fields the
 * customer typed (title, message, optional contact details), the
 * automatically captured application state, and the
 * signed-in customer (if any) so the team can reply directly.
 *
 * The context is an opaque object on purpose — the storefront decides what
 * is useful to capture and may add to it without a backend deploy. The only
 * rule here is the byte cap, which keeps a hostile client from turning the
 * feedback email into a 10 MB attachment.
 */

/** Hard cap on the serialised context. 32 KB comfortably holds the page,
 *  session, device and a 20-entry error ring buffer. */
export const MAX_CONTEXT_BYTES = 32 * 1024

/** A blank optional field arrives as "" from the form; treat it as absent. */
const blankToUndefined = (v: unknown) =>
  typeof v === "string" && v.trim() === "" ? undefined : v

/**
 * What the reporter typed into the Name / Phone / Email fields (2026-09-28).
 * ALL OPTIONAL (user decision, reconfirmed 2026-09-29): a guest may report
 * anonymously. Signed-in customers get them prefilled and may change them.
 * Distinct from `reporter`, which is the account the server saw on the auth
 * cookie.
 */
export const FeedbackContactSchema = z.object({
  name: z.preprocess(blankToUndefined, z.string().trim().max(120).optional()),
  phone: z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .max(40)
      .regex(/^\+?\(?[0-9][0-9\s()-]{5,}$/, "phone must be a phone number")
      .optional()
  ),
  email: z.preprocess(blankToUndefined, z.string().trim().max(254).email().optional()),
})

export type FeedbackContact = z.infer<typeof FeedbackContactSchema>

export const FeedbackBodySchema = z.object({
  /** Optional since 2026-09-29 (user): only the message is required. */
  title: z.preprocess(blankToUndefined, z.string().trim().max(120).optional()),
  message: z.string().trim().min(1).max(5000),
  context: z
    .record(z.string(), z.unknown())
    .optional()
    .refine(
      (c) => c === undefined || Buffer.byteLength(JSON.stringify(c), "utf8") <= MAX_CONTEXT_BYTES,
      { message: `context must serialise to at most ${MAX_CONTEXT_BYTES} bytes` }
    ),
  reporter: z
    .object({
      email: z.string().trim().email().optional(),
      customerId: z.string().trim().min(1).optional(),
    })
    .optional(),
  contact: FeedbackContactSchema.optional(),
})

export type FeedbackBody = z.infer<typeof FeedbackBodySchema>

const HEADLINE_MAX = 60

/** The email subject/heading: the title when one was given, else the start
 *  of the message's first line. */
export function feedbackHeadline(title: string | undefined, message: string): string {
  if (title) return title
  const firstLine = message.split(/\r?\n/).find((l) => l.trim())?.trim() ?? ""
  return firstLine.length > HEADLINE_MAX
    ? `${firstLine.slice(0, HEADLINE_MAX - 3).trimEnd()}...`
    : firstLine
}

/** Where feedback goes. Fixed by the client (2026-09-22); `FEEDBACK_RECIPIENTS`
 *  (comma-separated) overrides without a deploy. */
export const DEFAULT_FEEDBACK_RECIPIENTS: readonly string[] = [
  "stephen@authordigitallabs.com",
  "rachael@authordigitallabs.com",
  "developer@packaginggeneral.com",
  "hello@packaginggeneral.com",
]

export function feedbackRecipients(): string[] {
  const raw = process.env.FEEDBACK_RECIPIENTS
  const list = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
  return list.length ? list : [...DEFAULT_FEEDBACK_RECIPIENTS]
}
