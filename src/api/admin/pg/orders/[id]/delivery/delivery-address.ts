import { z } from "zod"
import type { QuoteContext } from "../../../../../../modules/yango-delivery/quote-plan"

/**
 * Staff edits to an order's delivery destination (2026-09-24, user request).
 *
 * The destination IS the order's shipping address row: name, phone,
 * `address_1`, and `metadata.{instructions, lat, lng}`, exactly what the
 * storefront's `saveDeliveryAddress` writes. Every reader (Yango booking,
 * tracking page, receipt, status SMS) reads that row, so editing it in place
 * is the whole change; nothing else needs a copy.
 *
 * Pure (no Medusa imports) so it unit-tests without a container. The route
 * owns the guards that need I/O; this file decides what the guards mean.
 *
 * The fee is deliberately NOT touched (user decision 2026-09-24): the
 * customer paid for the original pin, and any difference is settled by staff
 * outside the platform. The route only reports a fresh estimate.
 */

/** Same rules as the storefront's `normalizeGhanaPhone` (lib/validation.ts),
 *  so an edited number is stored in the same +233 E.164 shape checkout uses. */
export function normalizeGhanaPhone(value: string): string | null {
  let digits = value.replace(/[\s\-().]/g, "")
  if (digits.startsWith("+")) digits = digits.slice(1)
  if (!/^\d+$/.test(digits)) return null
  if (digits.startsWith("00233") && digits.length === 14) {
    digits = digits.slice(5)
  } else if (digits.startsWith("233") && digits.length === 12) {
    digits = digits.slice(3)
  } else if (digits.startsWith("0") && digits.length === 10) {
    digits = digits.slice(1)
  }
  if (!/^[235]\d{8}$/.test(digits)) return null
  return `+233${digits}`
}

export const PHONE_ERROR =
  "Enter a valid Ghana phone number, e.g. 024 123 4567 or +233 24 123 4567."

export const addressEditSchema = z.object({
  recipient_name: z.string().trim().min(1, "Enter the recipient's name.").max(120, "The name is too long."),
  phone: z
    .string()
    .trim()
    .min(1, "Enter the recipient's phone number.")
    .refine((v) => normalizeGhanaPhone(v) !== null, PHONE_ERROR),
  address: z.string().trim().min(1, "Enter the delivery address.").max(300, "The address is too long."),
  instructions: z.string().trim().max(500, "Delivery instructions are capped at 500 characters.").optional(),
  /** Absent = keep the stored pin. Ghana bounds, same as set_pin. */
  pin: z
    .object({
      lat: z.number().min(4.5, "Latitude outside Ghana").max(11.5, "Latitude outside Ghana"),
      lng: z.number().min(-3.5, "Longitude outside Ghana").max(1.5, "Longitude outside Ghana"),
    })
    .optional(),
})

export type AddressEdit = z.infer<typeof addressEditSchema>

export type StoredAddress = {
  id: string
  first_name?: string | null
  last_name?: string | null
  phone?: string | null
  address_1?: string | null
  metadata?: Record<string, unknown> | null
}

/** "First Last", without repeating a one-word name: checkout stores "Kofi"
 *  as first AND last name. */
export function recipientNameOf(
  a: { first_name?: string | null; last_name?: string | null } | null | undefined
): string {
  const first = (a?.first_name ?? "").trim()
  const last = (a?.last_name ?? "").trim()
  if (!last || last === first) return first
  return first ? `${first} ${last}` : last
}

function readPin(meta: Record<string, unknown>): { lat: number; lng: number } | null {
  const lat = Number(meta.lat ?? meta.latitude)
  const lng = Number(meta.lng ?? meta.longitude ?? meta.lon)
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
}

function readInstructions(meta: Record<string, unknown>): string {
  const v = meta.instructions ?? meta.delivery_instructions
  return typeof v === "string" ? v.trim() : ""
}

const fmtPin = (p: { lat: number; lng: number }) => `(${p.lat.toFixed(5)}, ${p.lng.toFixed(5)})`

export type AddressChange = {
  field: "recipient" | "phone" | "address" | "instructions" | "pin"
  from: string | null
  to: string
}

export type AddressUpdatePlan = {
  update: {
    id: string
    first_name: string
    last_name: string
    phone: string
    address_1: string
    metadata: Record<string, unknown>
  }
  changes: AddressChange[]
  pinMoved: boolean
}

/**
 * What to write, or null when the edit changes nothing. Compares the way a
 * person would: phone after normalising, name as displayed, pin to 5 decimals
 * (~1 m). Metadata keys this form doesn't own are carried over untouched.
 */
export function planAddressUpdate(current: StoredAddress, input: AddressEdit): AddressUpdatePlan | null {
  const meta = { ...(current.metadata ?? {}) }
  const phone = normalizeGhanaPhone(input.phone)!
  const [first, ...rest] = input.recipient_name.trim().split(/\s+/)
  const changes: AddressChange[] = []

  const oldName = recipientNameOf(current)
  const newName = input.recipient_name.trim().replace(/\s+/g, " ")
  if (oldName !== newName) changes.push({ field: "recipient", from: oldName || null, to: newName })

  const oldPhone = current.phone ?? ""
  if ((normalizeGhanaPhone(oldPhone) ?? oldPhone) !== phone)
    changes.push({ field: "phone", from: oldPhone || null, to: phone })

  const oldAddress = (current.address_1 ?? "").trim()
  if (oldAddress !== input.address) changes.push({ field: "address", from: oldAddress || null, to: input.address })

  const oldInstructions = readInstructions(meta)
  const newInstructions = input.instructions ?? ""
  if (oldInstructions !== newInstructions)
    changes.push({ field: "instructions", from: oldInstructions || null, to: newInstructions })

  const oldPin = readPin(meta)
  let pinMoved = false
  if (input.pin && (!oldPin || fmtPin(oldPin) !== fmtPin(input.pin))) {
    pinMoved = true
    changes.push({ field: "pin", from: oldPin ? fmtPin(oldPin) : null, to: fmtPin(input.pin) })
  }

  if (!changes.length) return null

  // The storefront writes `instructions`; drop the older key so the two can't
  // disagree after an edit.
  delete meta.delivery_instructions
  meta.instructions = newInstructions
  if (pinMoved && input.pin) {
    meta.lat = input.pin.lat
    meta.lng = input.pin.lng
  }

  return {
    update: {
      id: current.id,
      first_name: first,
      last_name: rest.join(" "),
      phone,
      address_1: input.address,
      metadata: meta,
    },
    changes,
    pinMoved,
  }
}

/** The Activity History sentence, in the operator's words. */
export function describeAddressChanges(changes: AddressChange[]): string {
  return changes
    .map((c) => {
      switch (c.field) {
        case "recipient":
          return c.from ? `changed the recipient from ${c.from} to ${c.to}` : `set the recipient to ${c.to}`
        case "phone":
          return c.from
            ? `changed the recipient phone from ${c.from} to ${c.to}`
            : `set the recipient phone to ${c.to}`
        case "address":
          return c.from
            ? `changed the delivery address from "${c.from}" to "${c.to}"`
            : `set the delivery address to "${c.to}"`
        case "instructions":
          if (!c.to) return `cleared the delivery instructions (were "${c.from}")`
          return c.from
            ? `changed the delivery instructions from "${c.from}" to "${c.to}"`
            : `added delivery instructions "${c.to}"`
        case "pin":
          return c.from ? `moved the delivery map pin from ${c.from} to ${c.to}` : `set the delivery map pin ${c.to}`
      }
    })
    .join("; ")
}

/** Why the destination can't be edited right now, or null when it can. */
export function addressEditBlocker(input: {
  stage: string
  fulfillment: "delivery" | "pickup" | string
  bookingLive: boolean
}): string | null {
  if (input.fulfillment === "pickup")
    return "This is a pickup order. The customer collects it, so there is no delivery address to edit."
  if (input.stage === "cancelled") return "This order is cancelled, so its delivery address can't be changed."
  if (input.stage === "delivered") return "This order has been delivered, so its delivery address can't be changed."
  if (input.bookingLive)
    return "A courier is booked to the current address. Cancel the booking before changing the destination."
  return null
}

type OrderLine = {
  quantity?: number | null
  detail?: { quantity?: number | null } | null
  metadata?: Record<string, unknown> | null
  variant?: { weight?: number | null; length?: number | null; width?: number | null; height?: number | null } | null
  product?: { weight?: number | null } | null
}

/** The order's lines in the shape the checkout quote planner reads, with the
 *  new pin, so the estimate is priced exactly the way checkout priced the
 *  original (same class ladder, weights and markup). */
export function quoteContextFromOrder(
  items: Array<OrderLine | null> | null | undefined,
  pin: { lat: number; lng: number }
): QuoteContext {
  return {
    items: (items ?? []).filter((i): i is OrderLine => !!i).map((i) => ({
      quantity: Number(i.detail?.quantity ?? i.quantity ?? 0),
      metadata: i.metadata ?? null,
      variant: i.variant ?? null,
      product: i.product ?? null,
    })),
    shipping_address: { metadata: { lat: pin.lat, lng: pin.lng } },
  }
}
