import type { ClaimProgress } from "./claim-progress"
import type { CourierPhoneResponse } from "./types"

/**
 * What the CUSTOMER is told about their courier (2026-09-24, user request):
 * name, vehicle and a number to call, in the "on its way" SMS + email and on
 * the tracking page.
 *
 * ⚠ Only once the courier has actually PICKED UP the order (user rule: "only
 * after the courier has successfully picked up the order and it's actually on
 * its way"). Before pickup the courier may still be reassigned; after the trip
 * the details are noise. `customerCourier` is the one gate every channel uses.
 *
 * The phone is Yango's TEMPORARY forwarded number (`driver-voiceforwarding`:
 * phone + extension + ttl_seconds), never the courier's own. The SMS and email
 * print the number captured at pickup and may outlive it (user accepted that);
 * the poller keeps the stored one fresh so the tracking page stays callable.
 *
 * ⚠ Neither `performer_info` nor voiceforwarding has been seen live yet (see
 * claim-progress.ts). Everything missing drops out; nothing renders "undefined".
 */

export type CustomerCourier = {
  name: string | null
  vehicle: string | null
  phone: string | null
  ext: string | null
}

type PhoneFields = Pick<
  ClaimProgress,
  "courier_phone" | "courier_phone_ext" | "courier_phone_expires_at"
>

/** Yango statuses between pickup and hand-over. */
export const ON_THE_WAY_STATUSES = new Set<string>([
  "pickuped",
  "delivery_arrived",
  "ready_for_delivery_confirmation",
  "pay_waiting",
])

/** Refresh the forwarded number this long before Yango says it expires. */
const REFRESH_MARGIN_MS = 10 * 60 * 1000

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null
}

/**
 * Yango's courier records can carry CYRILLIC letters that only look Latin
 * (seen live 2026-09-25: plate "М-25-НD416" with Cyrillic М and Н). GSM-7 has
 * no Cyrillic, so the SMS cleanup dropped them and the text read "-25-D416".
 * Ghana plates and vehicle models are Latin, so map each lookalike to its
 * Latin twin. Vehicle fields only: a name is never rewritten letter by letter.
 */
const CYRILLIC_LOOKALIKES: Record<string, string> = {
  А: "A", В: "B", Е: "E", К: "K", М: "M", Н: "H", О: "O", Р: "P",
  С: "C", Т: "T", У: "Y", Х: "X", І: "I", Ј: "J", Ѕ: "S",
  а: "a", в: "b", е: "e", к: "k", м: "m", н: "h", о: "o", р: "p",
  с: "c", т: "t", у: "y", х: "x", і: "i", ј: "j", ѕ: "s",
}

function latinLookalikes(s: string | null): string | null {
  return s ? s.replace(/[Ѐ-ӿ]/g, (ch) => CYRILLIC_LOOKALIKES[ch] ?? ch) : s
}

/** "Toyota Corolla, GR 1234-24"; the transport type when neither is known. */
export function vehicleLine(p: ClaimProgress | null | undefined): string | null {
  if (!p) return null
  const line = [latinLookalikes(str(p.car_model)), latinLookalikes(str(p.car_number))]
    .filter(Boolean)
    .join(", ")
  if (line) return line
  const type = str(p.transport_type)
  return type ? type.charAt(0).toUpperCase() + type.slice(1) : null
}

/** The customer-facing courier, or null when it must not (or cannot) be shown. */
export function customerCourier(
  yangoStatus: string | null | undefined,
  progress: ClaimProgress | null | undefined
): CustomerCourier | null {
  if (!yangoStatus || !ON_THE_WAY_STATUSES.has(yangoStatus) || !progress) return null
  const phone = str(progress.courier_phone)
  const courier: CustomerCourier = {
    name: str(progress.courier_name),
    vehicle: vehicleLine(progress),
    phone,
    ext: phone ? str(progress.courier_phone_ext) : null,
  }
  return courier.name || courier.vehicle || courier.phone ? courier : null
}

export type TrackingPageCourier = CustomerCourier & { tracking_url: string | null }

/** The public tracking page's courier box: the order's ops stage must be
 *  in_transit (hidden once staff mark it delivered, whatever Yango last said)
 *  AND Yango must report it picked up. Yango's live link rides along. */
export function trackingPageCourier(
  a:
    | {
        stage?: string | null
        yango_claim_id?: string | null
        yango_status?: string | null
        yango_progress?: unknown
        yango_tracking_url?: string | null
      }
    | null
    | undefined
): TrackingPageCourier | null {
  if (!a?.yango_claim_id || a.stage !== "in_transit") return null
  if (!a.yango_status || !ON_THE_WAY_STATUSES.has(a.yango_status)) return null
  const c = customerCourier(a.yango_status, (a.yango_progress as ClaimProgress | null) ?? null)
  const tracking_url = str(a.yango_tracking_url)
  if (!c && !tracking_url) return null
  return { ...(c ?? { name: null, vehicle: null, phone: null, ext: null }), tracking_url }
}

/** A voiceforwarding response as snapshot fields; null when unusable. */
export function phoneFromForwarding(
  res: CourierPhoneResponse | null | undefined,
  now: Date = new Date()
): PhoneFields | null {
  const phone = str(res?.phone)
  if (!phone) return null
  const ttl = Number(res?.ttl_seconds)
  return {
    courier_phone: phone,
    courier_phone_ext: str(res?.ext),
    courier_phone_expires_at:
      Number.isFinite(ttl) && ttl > 0
        ? new Date(now.getTime() + ttl * 1000).toISOString()
        : null,
  }
}

/** True when there is no number, no known expiry, or it expires soon. */
export function phoneNeedsRefresh(
  progress: ClaimProgress | null | undefined,
  now: Date = new Date()
): boolean {
  if (!str(progress?.courier_phone)) return true
  const expires = Date.parse(String(progress?.courier_phone_expires_at ?? ""))
  if (!Number.isFinite(expires)) return true
  return expires - now.getTime() < REFRESH_MARGIN_MS
}

/** The stored number, kept across snapshots only for the SAME courier — a
 *  reassigned delivery must never show the previous courier's line. */
export function carryCourierPhone(
  previous: ClaimProgress | null | undefined,
  courierName: string | null
): PhoneFields | Record<string, never> {
  if (!previous || !str(previous.courier_phone)) return {}
  if (str(previous.courier_name) !== str(courierName)) return {}
  return {
    courier_phone: previous.courier_phone ?? null,
    courier_phone_ext: previous.courier_phone_ext ?? null,
    courier_phone_expires_at: previous.courier_phone_expires_at ?? null,
  }
}

/** "+233302000000 ext 0163" (plain text: SMS + email text part). */
export function formatCourierPhone(phone: string, ext: string | null | undefined): string {
  return ext ? `${phone} ext ${ext}` : phone
}
