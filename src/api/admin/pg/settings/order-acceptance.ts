/**
 * Order Acceptance — the master "taking orders" switch on Settings (client,
 * 2026-10-16), plus what the storefront's "Orders paused" page says.
 *
 * Decisions (user, 2026-10-16):
 *  - There is NO separate on/off flag. Orders are OPEN while at least one of
 *    the pickup / delivery switches (`./fulfillment-methods.ts`) is on, so
 *    switching both off individually also reads as paused. One rule, one
 *    source of truth, and the delivery route's existing `checkout_paused`
 *    refusal is already the enforcement.
 *  - Master OFF switches both methods off. Master ON from OFF switches both
 *    back on. Saving while already ON leaves the methods alone, so either can
 *    still be off on its own.
 *  - Only the closed page's message and the expected reopen date are stored,
 *    under `store.metadata.order_acceptance`. Reopening clears the date (it
 *    would be stale next time) and keeps the message as next time's prefill.
 */

import {
  readFulfillmentMethods,
  type FulfillmentMethodsConfig,
} from "./fulfillment-methods"

export const ORDER_ACCEPTANCE_KEY = "order_acceptance"
export const MESSAGE_MAX_LENGTH = 500

export type OrderAcceptanceStored = {
  /** Empty = the storefront's default message. */
  message: string
  /** "YYYY-MM-DD", or null when no date was given. */
  reopen_date: string | null
}

export type OrderAcceptance = OrderAcceptanceStored & { open: boolean }

export type OrderAcceptanceInput = {
  open: boolean
  message: string
  reopen_date: string | null
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** A real calendar date in YYYY-MM-DD form (no 2026-02-30). */
export function isIsoDate(value: string): boolean {
  const m = DATE_RE.exec(value)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.toISOString().slice(0, 10) === value
}

/** Today in Ghana (GMT, no DST), as YYYY-MM-DD. */
export function ghanaToday(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

export function readOrderAcceptance(
  metadata: Record<string, unknown> | null | undefined
): OrderAcceptance {
  const methods = readFulfillmentMethods(metadata)
  const raw = metadata?.[ORDER_ACCEPTANCE_KEY]
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const message =
    typeof r.message === "string" ? r.message.trim().slice(0, MESSAGE_MAX_LENGTH) : ""
  const reopen =
    typeof r.reopen_date === "string" && isIsoDate(r.reopen_date) ? r.reopen_date : null
  return { open: methods.pickup || methods.delivery, message, reopen_date: reopen }
}

export type OrderAcceptanceError = {
  field: "open" | "message" | "reopen_date" | "config"
  message: string
}

/** Field errors for a submitted form; empty when it can be saved. */
export function validateOrderAcceptance(
  input: unknown,
  now: Date = new Date()
): OrderAcceptanceError[] {
  if (!input || typeof input !== "object") {
    return [{ field: "config", message: "Order acceptance settings are missing." }]
  }
  const r = input as Record<string, unknown>
  if (typeof r.open !== "boolean") {
    return [{ field: "open", message: "Order acceptance must be on or off." }]
  }
  if (r.message !== undefined && r.message !== null && typeof r.message !== "string") {
    return [{ field: "message", message: "The message must be text." }]
  }
  if (typeof r.message === "string" && r.message.trim().length > MESSAGE_MAX_LENGTH) {
    return [
      {
        field: "message",
        message: `Keep the message to ${MESSAGE_MAX_LENGTH} characters or fewer.`,
      },
    ]
  }
  const date = r.reopen_date
  if (date !== undefined && date !== null && date !== "") {
    if (typeof date !== "string" || !isIsoDate(date)) {
      return [{ field: "reopen_date", message: "Enter a valid reopen date." }]
    }
    // Only checked when pausing: a reopen save clears the date anyway.
    if (!r.open && date < ghanaToday(now)) {
      return [{ field: "reopen_date", message: "The reopen date can't be in the past." }]
    }
  }
  return []
}

/** The normalised form (call after `validateOrderAcceptance` passed). */
export function normalizeOrderAcceptance(input: Record<string, unknown>): OrderAcceptanceInput {
  const date = input.reopen_date
  return {
    open: input.open as boolean,
    message: typeof input.message === "string" ? input.message.trim() : "",
    reopen_date: typeof date === "string" && date !== "" ? date : null,
  }
}

/**
 * What a save writes. Pausing switches both methods off; reopening a paused
 * store switches both on; saving "keep open" on an open store leaves the
 * methods exactly as they are (one may be off on its own).
 */
export function planOrderAcceptance(
  current: FulfillmentMethodsConfig,
  input: OrderAcceptanceInput
): { methods: FulfillmentMethodsConfig; stored: OrderAcceptanceStored } {
  const isOpen = current.pickup || current.delivery
  if (!input.open) {
    return {
      methods: { pickup: false, delivery: false },
      stored: { message: input.message, reopen_date: input.reopen_date },
    }
  }
  return {
    methods: isOpen ? { ...current } : { pickup: true, delivery: true },
    stored: { message: input.message, reopen_date: null },
  }
}
