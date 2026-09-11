import SmsModuleService from "../service"

const ORIGINAL_ENV = process.env
const MSISDN = "233240000000"

function makeService() {
  const logger = { info() {}, warn() {}, error() {} } as any
  const svc = new SmsModuleService({ logger } as any)
  // The generated repository methods need a DB; stub them so the unit tests
  // exercise the adapter + recording logic, not MikroORM.
  ;(svc as any).createSmsMessages = jest.fn(async (row: any) => ({ id: "sms_1", ...row }))
  ;(svc as any).listSmsMessages = jest.fn(async () => [])
  ;(svc as any).updateSmsMessages = jest.fn(async (row: any) => row)
  return svc
}

function fetchWith(payload: any, status = 200) {
  return jest.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }))
}

function lastCall(fetchMock: jest.Mock): { url: string; init: any; body: any } {
  const call = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as any
  return { url: call[0], init: call[1], body: JSON.parse(call[1].body) }
}

const okPayload = { status: "success", data: [{ recipient: MSISDN, id: "uuid-1" }] }

describe("SmsModuleService — Arkesel SMS adapter", () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    process.env.SMS_ENABLED = "true"
    process.env.SMS_PROVIDER = "arkesel"
    process.env.SMS_API_KEY = "ak_live"
    process.env.SMS_SENDER_ID = "PackGen"
    delete process.env.SMS_SANDBOX
    delete process.env.SMS_CALLBACK_SECRET
    delete process.env.MEDUSA_BACKEND_URL
  })
  afterEach(() => {
    process.env = ORIGINAL_ENV
    jest.restoreAllMocks()
  })

  it("posts the api-key header + sender/message/recipients and returns the recipient's message id", async () => {
    const fetchMock = fetchWith(okPayload)
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    const res = await svc.send({ to: "0240000000", body: "hello", tag: "t" })

    expect(res).toEqual({ sent: true, id: "uuid-1" })
    const { url, init, body } = lastCall(fetchMock)
    expect(url).toBe("https://sms.arkesel.com/api/v2/sms/send")
    expect(init.headers["api-key"]).toBe("ak_live")
    expect(body).toEqual({ sender: "PackGen", message: "hello", recipients: [MSISDN] })
    expect(body).not.toHaveProperty("sandbox")
    expect(body).not.toHaveProperty("callback_url")
  })

  it("fails when Arkesel reports the recipient under 'invalid numbers'", async () => {
    ;(global as any).fetch = fetchWith({
      status: "success",
      data: [{ "invalid numbers": [MSISDN] }],
    })
    const svc = makeService()

    const res = await svc.send({ to: "0240000000", body: "hello" })

    expect(res.sent).toBe(false)
    expect(res.error).toMatch(/invalid/i)
  })

  it("fails when no message id comes back for the recipient", async () => {
    ;(global as any).fetch = fetchWith({ status: "success", data: [] })
    const svc = makeService()

    const res = await svc.send({ to: "0240000000", body: "hello" })

    expect(res.sent).toBe(false)
    expect(res.error).toMatch(/no message id/i)
  })

  it("surfaces Arkesel's own message on an HTTP 402", async () => {
    ;(global as any).fetch = fetchWith({ status: "error", message: "Insufficient balance" }, 402)
    const svc = makeService()

    const res = await svc.send({ to: "0240000000", body: "hello" })

    expect(res.sent).toBe(false)
    expect(res.error).toBe("Insufficient balance")
  })

  it("maps a bodiless HTTP 402/401/403/422 to a readable reason", async () => {
    ;(global as any).fetch = fetchWith({}, 402)
    const svc = makeService()

    const res = await svc.send({ to: "0240000000", body: "hello" })

    expect(res.error).toBe("Arkesel HTTP 402 (insufficient balance)")
  })

  it("sends sandbox:true when SMS_SANDBOX=true", async () => {
    process.env.SMS_SANDBOX = "true"
    const fetchMock = fetchWith(okPayload)
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.send({ to: "0240000000", body: "hello" })

    expect(lastCall(fetchMock).body.sandbox).toBe(true)
  })

  it("adds callback_url when MEDUSA_BACKEND_URL and SMS_CALLBACK_SECRET are set", async () => {
    process.env.MEDUSA_BACKEND_URL = "https://api.example.com/"
    process.env.SMS_CALLBACK_SECRET = "sekret"
    const fetchMock = fetchWith(okPayload)
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.send({ to: "0240000000", body: "hello" })

    expect(lastCall(fetchMock).body.callback_url).toBe(
      "https://api.example.com/webhooks/arkesel/sms-status/sekret"
    )
  })

  it("omits callback_url when SMS_CALLBACK_SECRET is unset", async () => {
    process.env.MEDUSA_BACKEND_URL = "https://api.example.com"
    const fetchMock = fetchWith(okPayload)
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.send({ to: "0240000000", body: "hello" })

    expect(lastCall(fetchMock).body).not.toHaveProperty("callback_url")
  })
})

describe("SmsModuleService — send records an sms_message row", () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    process.env.SMS_ENABLED = "true"
    process.env.SMS_PROVIDER = "arkesel"
    process.env.SMS_API_KEY = "ak_live"
  })
  afterEach(() => {
    process.env = ORIGINAL_ENV
    jest.restoreAllMocks()
  })

  it("creates a row with provider id, order id, tag and recipient after a successful send", async () => {
    ;(global as any).fetch = fetchWith(okPayload)
    const svc = makeService()

    await svc.send({ to: "0240000000", body: "hello", tag: "order-confirmation", orderId: "order_1" })

    expect((svc as any).createSmsMessages).toHaveBeenCalledWith({
      provider: "arkesel",
      provider_id: "uuid-1",
      order_id: "order_1",
      tag: "order-confirmation",
      recipient: MSISDN,
      status: "sent",
    })
  })

  it("still reports sent:true when recording the row throws", async () => {
    ;(global as any).fetch = fetchWith(okPayload)
    const svc = makeService()
    ;(svc as any).createSmsMessages = jest.fn(async () => {
      throw new Error("db down")
    })

    const res = await svc.send({ to: "0240000000", body: "hello" })

    expect(res).toEqual({ sent: true, id: "uuid-1" })
  })

  it("does not record anything when the send fails", async () => {
    ;(global as any).fetch = fetchWith({ message: "nope" }, 422)
    const svc = makeService()

    await svc.send({ to: "0240000000", body: "hello" })

    expect((svc as any).createSmsMessages).not.toHaveBeenCalled()
  })
})

describe("SmsModuleService — recordDeliveryStatus (Arkesel callback)", () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    process.env.SMS_PROVIDER = "arkesel"
    process.env.SMS_API_KEY = "ak_live"
  })
  afterEach(() => {
    process.env = ORIGINAL_ENV
  })

  it("updates the matching row (lower-cased status, delivered_at on DELIVERED) and returns 'updated'", async () => {
    const svc = makeService()
    ;(svc as any).listSmsMessages = jest.fn(async () => [{ id: "sms_1" }])

    const out = await svc.recordDeliveryStatus({
      provider: "arkesel",
      providerId: "uuid-1",
      status: "DELIVERED",
    })

    expect(out).toBe("updated")
    expect((svc as any).listSmsMessages).toHaveBeenCalledWith({
      provider: "arkesel",
      provider_id: "uuid-1",
    })
    const row = (svc as any).updateSmsMessages.mock.calls[0][0]
    expect(row.id).toBe("sms_1")
    expect(row.status).toBe("delivered")
    expect(row.delivered_at).toBeInstanceOf(Date)
  })

  it("leaves delivered_at null for a non-delivered status", async () => {
    const svc = makeService()
    ;(svc as any).listSmsMessages = jest.fn(async () => [{ id: "sms_1" }])

    await svc.recordDeliveryStatus({
      provider: "arkesel",
      providerId: "uuid-1",
      status: "NOT_DELIVERED",
    })

    const row = (svc as any).updateSmsMessages.mock.calls[0][0]
    expect(row.status).toBe("not_delivered")
    expect(row.delivered_at).toBeNull()
  })

  it("returns 'unknown' and updates nothing when no row matches", async () => {
    const svc = makeService()

    const out = await svc.recordDeliveryStatus({
      provider: "arkesel",
      providerId: "nope",
      status: "DELIVERED",
    })

    expect(out).toBe("unknown")
    expect((svc as any).updateSmsMessages).not.toHaveBeenCalled()
  })
})

describe("SmsModuleService — WhatsApp provider is independent of SMS_PROVIDER", () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    process.env.SMS_ENABLED = "true"
    process.env.SMS_PROVIDER = "arkesel"
    process.env.SMS_API_KEY = "ak_live"
    process.env.WHATSAPP_ENABLED = "true"
    process.env.TWILIO_ACCOUNT_SID = "AC123"
    process.env.TWILIO_AUTH_TOKEN = "tok"
    process.env.TWILIO_MESSAGING_SERVICE_SID = "MG123"
    delete process.env.WHATSAPP_PROVIDER
  })
  afterEach(() => {
    process.env = ORIGINAL_ENV
  })

  it("stays enabled through Twilio when SMS moves to Arkesel (WHATSAPP_PROVIDER defaults to twilio)", () => {
    const svc = makeService()
    expect(svc.isWhatsappEnabled()).toBe(true)
  })

  it("WHATSAPP_PROVIDER=off disables WhatsApp even with Twilio creds present", () => {
    process.env.WHATSAPP_PROVIDER = "off"
    const svc = makeService()
    expect(svc.isWhatsappEnabled()).toBe(false)
  })
})

describe("SmsModuleService — Arkesel legacy v1 path (SMS_ARKESEL_API=v1)", () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    process.env.SMS_ENABLED = "true"
    process.env.SMS_PROVIDER = "arkesel"
    process.env.SMS_API_KEY = "ak_live"
    process.env.SMS_SENDER_ID = "PackGeneral"
    process.env.SMS_ARKESEL_API = "v1"
    // Set so the test proves the v1 path ignores them (v1 has no callback).
    process.env.MEDUSA_BACKEND_URL = "https://api.example.com"
    process.env.SMS_CALLBACK_SECRET = "sekret"
  })
  afterEach(() => {
    process.env = ORIGINAL_ENV
    jest.restoreAllMocks()
  })

  it("GETs /sms/api?action=send-sms with api_key/to/from/sms and reports sent (v1 returns no id)", async () => {
    const fetchMock = fetchWith({ code: "ok", message: "Successfully Sent", balance: 1818 })
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    const res = await svc.send({ to: "0240000000", body: "hello & bye", tag: "t" })

    expect(res).toEqual({ sent: true, id: undefined })
    const call = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as any
    const url = new URL(call[0])
    expect(url.origin + url.pathname).toBe("https://sms.arkesel.com/sms/api")
    expect(url.searchParams.get("action")).toBe("send-sms")
    expect(url.searchParams.get("api_key")).toBe("ak_live")
    expect(url.searchParams.get("to")).toBe(MSISDN)
    expect(url.searchParams.get("from")).toBe("PackGeneral")
    expect(url.searchParams.get("sms")).toBe("hello & bye")
    expect(url.searchParams.has("callback_url")).toBe(false)
    expect(call[1]?.method ?? "GET").toBe("GET")
  })

  it("surfaces Arkesel's v1 message on a non-ok code", async () => {
    ;(global as any).fetch = fetchWith({ code: "106", message: "Invalid Sender ID" })
    const svc = makeService()

    const res = await svc.send({ to: "0240000000", body: "hello" })

    expect(res.sent).toBe(false)
    expect(res.error).toBe("Invalid Sender ID")
  })

  it("maps a bare v1 code to a readable reason", async () => {
    ;(global as any).fetch = fetchWith({ code: "105" })
    const svc = makeService()

    const res = await svc.send({ to: "0240000000", body: "hello" })

    expect(res.error).toBe("Arkesel v1 code 105 (insufficient balance)")
  })

  it("records the row with a null provider_id", async () => {
    ;(global as any).fetch = fetchWith({ code: "ok", message: "Successfully Sent" })
    const svc = makeService()

    await svc.send({ to: "0240000000", body: "hello", tag: "order-confirmation", orderId: "order_1" })

    expect((svc as any).createSmsMessages).toHaveBeenCalledWith({
      provider: "arkesel",
      provider_id: null,
      order_id: "order_1",
      tag: "order-confirmation",
      recipient: MSISDN,
      status: "sent",
    })
  })

  it("v2 stays the default when SMS_ARKESEL_API is unset", async () => {
    delete process.env.SMS_ARKESEL_API
    const fetchMock = fetchWith(okPayload)
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.send({ to: "0240000000", body: "hello" })

    const call = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as any
    expect(call[0]).toBe("https://sms.arkesel.com/api/v2/sms/send")
    expect(call[1].method).toBe("POST")
  })
})
