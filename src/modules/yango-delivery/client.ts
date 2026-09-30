import type { Logger } from "@medusajs/framework/types"

import type {
  CancelInfoResponse,
  CourierPhoneResponse,
  CancelRequest,
  CheckPriceRequest,
  CheckPriceResponse,
  Claim,
  ClaimCreateRequest,
  ConfirmationCodeResponse,
  PerformerPositionResponse,
  TariffsResponse,
  TrackingLinksResponse,
} from "./types"

/**
 * Thin HTTP wrapper for Yango Delivery's B2B Cargo API v2.
 *
 * Auth: OAuth bearer token issued from the merchant's Yango personal account
 * (Integration tab). Token is invalidated whenever the account password
 * changes — operational note for the runbook.
 *
 * Base URL: `https://b2b.delivery.yango.tech` by default. Yango exposes the
 * same endpoint family as Yandex Delivery (`/b2b/cargo/integration/v2/...`).
 *
 * No SDK dependency — just `fetch`. Each call:
 *   - JSON in / JSON out
 *   - one retry on 5xx with jittered backoff
 *   - throws YangoApiError on non-2xx (preserves status + body for callers)
 */
export class YangoApiError extends Error {
  readonly status: number
  readonly endpoint: string
  readonly body: unknown
  constructor(endpoint: string, status: number, body: unknown, message?: string) {
    super(
      message ||
        `Yango ${endpoint} → HTTP ${status}: ${
          typeof body === "string" ? body : JSON.stringify(body)
        }`
    )
    this.name = "YangoApiError"
    this.status = status
    this.endpoint = endpoint
    this.body = body
  }
}

export interface YangoClientOptions {
  oauthToken: string
  baseUrl?: string
  /** Request timeout in milliseconds (default 15s). */
  timeoutMs?: number
  logger?: Logger
}

/**
 * Per-call overrides of the client's defaults (15 s timeout, one 5xx retry).
 * Used by the CHECKOUT quote path, which runs inside Medusa's cart lock and
 * has a fallback fee to fall back on; the booking path (claims/create,
 * accept, cancel, info) keeps the defaults.
 */
export interface YangoRequestOptions {
  /** Request timeout for this call only. */
  timeoutMs?: number
  /** `false` disables the single 5xx retry for this call only. */
  retry?: boolean
}

export class YangoClient {
  private readonly baseUrl: string
  private readonly token: string
  private readonly timeoutMs: number
  private readonly logger?: Logger

  constructor(opts: YangoClientOptions) {
    if (!opts.oauthToken) {
      throw new Error("YangoClient: oauthToken is required")
    }
    this.token = opts.oauthToken
    this.baseUrl = (opts.baseUrl || "https://b2b.delivery.yango.tech").replace(/\/+$/, "")
    this.timeoutMs = opts.timeoutMs ?? 15_000
    this.logger = opts.logger
  }

  /** Estimate the delivery cost without creating a claim. */
  async checkPrice(payload: CheckPriceRequest, opts?: YangoRequestOptions): Promise<CheckPriceResponse> {
    return this.post("/b2b/cargo/integration/v2/check-price", payload, opts?.retry ?? true, opts?.timeoutMs)
  }

  /**
   * Create a claim in the `new`/`estimating` state.
   *
   * ⚠ `request_id` is the idempotency key and the reference requires it:
   * every claim needs its own unique value, and REUSING one returns the
   * existing claim instead of creating a second. Callers who might retry
   * (the booking step) should pass a stable id per booking attempt —
   * e.g. derived from the fulfillment id — so a network retry can't
   * dispatch two couriers. Left to default only in throwaway contexts.
   */
  async createClaim(
    payload: ClaimCreateRequest,
    requestId?: string
  ): Promise<Claim> {
    const rid = requestId ?? crypto.randomUUID()
    return this.post(
      `/b2b/cargo/integration/v2/claims/create?request_id=${encodeURIComponent(rid)}`,
      payload
    )
  }

  /**
   * Delivery methods/tariffs available at a geographic point — the reference
   * says the published class/vehicle lists vary by city, so this is how the
   * Accra list is discovered rather than assumed. Read-only.
   */
  async getTariffs(startPoint: [number, number]): Promise<TariffsResponse> {
    return this.post("/b2b/cargo/integration/v2/tariffs", {
      start_point: startPoint,
    })
  }

  // ⚠ LIVE-VALIDATED 2026-09-03 (first real booking): the claim-scoped
  // endpoints take `claim_id` as a QUERY parameter, not in the body —
  // sending it in the body returns 400 "Missing claim_id in query". Matches
  // the published reference (`POST /v2/claims/info?claim_id=…`).

  /** Read claim state. Use this for status polling. */
  async getClaim(claimId: string): Promise<Claim> {
    return this.post(
      `/b2b/cargo/integration/v2/claims/info?claim_id=${encodeURIComponent(claimId)}`,
      {}
    )
  }

  /** Confirm a `ready_for_approval` claim — moves it to `accepted`. */
  async acceptClaim(claimId: string, version: number): Promise<Claim> {
    // NO automatic retry — not idempotent (see `post`).
    return this.post(
      `/b2b/cargo/integration/v2/claims/accept?claim_id=${encodeURIComponent(claimId)}`,
      { version },
      false
    )
  }

  /** Get the public tracking links for a claim (post-acceptance). */
  async getTrackingLinks(claimId: string): Promise<TrackingLinksResponse> {
    return this.get("/b2b/cargo/integration/v2/claims/tracking-links", { claim_id: claimId })
  }

  /** Read the current cancel state + fee (call BEFORE attempting cancel). */
  async getCancelInfo(claimId: string): Promise<CancelInfoResponse> {
    return this.post(
      `/b2b/cargo/integration/v2/claims/cancel-info?claim_id=${encodeURIComponent(claimId)}`,
      {}
    )
  }

  /** Cancel a previously accepted claim. */
  async cancelClaim(req: CancelRequest): Promise<Claim> {
    // NO automatic retry — not idempotent (see `post`).
    return this.post(
      `/b2b/cargo/integration/v2/claims/cancel?claim_id=${encodeURIComponent(req.id)}`,
      { version: req.version, cancel_state: req.cancel_state },
      false
    )
  }

  /**
   * The confirmation code for the claim's CURRENT stop. We never set
   * `skip_confirmation`, so Yango asks the courier for a code at pickup and
   * at delivery and texts it to that stop's contact phone. The texts did not
   * arrive on the first real delivery (2026-09-29), so the admin shows the
   * code itself. `claim_id` rides in the BODY here (live-validated). A read:
   * safe to retry.
   */
  async getConfirmationCode(claimId: string): Promise<ConfirmationCodeResponse> {
    return this.post("/b2b/cargo/integration/v2/claims/confirmation_code", {
      claim_id: claimId,
    })
  }

  /** Live courier position — only meaningful between `performer_found` and `delivered`. */
  async getPerformerPosition(claimId: string): Promise<PerformerPositionResponse> {
    return this.get("/b2b/cargo/integration/v2/claims/performer-position", {
      claim_id: claimId,
    })
  }

  /** Temporary forwarded number for the assigned courier. `pointId` is the
   *  route point the caller is (Yango's `route_points[].id`) — the customer's
   *  destination for the customer-facing number. Safe to retry (a read). */
  async getCourierPhone(claimId: string, pointId?: number): Promise<CourierPhoneResponse> {
    return this.post("/b2b/cargo/integration/v2/driver-voiceforwarding", {
      claim_id: claimId,
      ...(Number.isFinite(pointId) ? { point_id: pointId } : {}),
    })
  }

  // ── HTTP plumbing ──────────────────────────────────────────────────────────

  /**
   * `retry` — one automatic retry on 5xx. ONLY for calls that are safe to
   * repeat: reads, check-price, and claims/create (its request_id dedups at
   * Yango). accept and cancel are state transitions with no idempotency
   * key: a 5xx on a request Yango actually processed, followed by an
   * automatic re-send, is a double accept — the transport-level twin of the
   * double-booking bug (review 2026-09-04). Those callers pass `false` and
   * let the route's resume logic decide from the claim's real status.
   */
  private async post<T>(endpoint: string, payload: unknown, retry = true, timeoutMs?: number): Promise<T> {
    return this.request<T>("POST", endpoint, payload, retry, timeoutMs)
  }

  private async get<T>(endpoint: string, query?: Record<string, string>): Promise<T> {
    const qs = query ? `?${new URLSearchParams(query).toString()}` : ""
    return this.request<T>("GET", `${endpoint}${qs}`, undefined, true)
  }

  private async request<T>(
    method: "GET" | "POST",
    endpoint: string,
    body: unknown,
    retry: boolean,
    timeoutMs: number = this.timeoutMs
  ): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`

    // At most one retry on 5xx, and only when `retry` says the call is safe
    // to repeat. Yango's B2B is generally stable — don't hammer.
    const attempts = retry ? 2 : 1
    let lastErr: unknown
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        return await this.fetchOnce<T>(method, url, body, timeoutMs)
      } catch (err) {
        lastErr = err
        if (err instanceof YangoApiError && err.status < 500) throw err
        if (attempt < attempts - 1) {
          await new Promise((r) => setTimeout(r, 200 + Math.random() * 300))
          continue
        }
        throw err
      }
    }
    throw lastErr
  }

  private async fetchOnce<T>(
    method: "GET" | "POST",
    url: string,
    body: unknown,
    timeoutMs: number
  ): Promise<T> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          // Yango B2B asks integrators to send a unique idempotency token per
          // logical request. We mint one per call site — for `claims/create`
          // the caller should override this via a stable order-derived token.
          "Accept-Language": "en",
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      })
      const text = await res.text()
      const json = text ? safeParse(text) : null
      if (!res.ok) {
        throw new YangoApiError(url, res.status, json ?? text)
      }
      return json as T
    } catch (err) {
      if (err instanceof YangoApiError) throw err
      if ((err as Error).name === "AbortError") {
        throw new YangoApiError(url, 0, null, `Yango request timed out after ${timeoutMs}ms`)
      }
      throw new YangoApiError(url, 0, null, `Yango request failed: ${(err as Error).message}`)
    } finally {
      clearTimeout(timer)
    }
  }
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}
