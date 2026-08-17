import SmsModuleService, { SendTemplatedInput } from "../service"

const ORIGINAL_ENV = process.env

function makeService() {
  const logger = { info() {}, warn() {}, error() {} } as any
  return new SmsModuleService({ logger })
}

function okFetch(payload: any = { sid: "SM123" }, status = 201) {
  return jest.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }))
}

function lastBody(fetchMock: jest.Mock): string {
  const call = fetchMock.mock.calls[fetchMock.mock.calls.length - 1]
  return call[1].body as string
}

describe("SmsModuleService — WhatsApp templated send", () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    process.env.SMS_ENABLED = "true"
    process.env.SMS_PROVIDER = "twilio"
    process.env.TWILIO_ACCOUNT_SID = "AC123"
    process.env.TWILIO_AUTH_TOKEN = "tok"
    process.env.TWILIO_MESSAGING_SERVICE_SID = "MG123"
    process.env.WHATSAPP_ENABLED = "true"
  })
  afterEach(() => {
    process.env = ORIGINAL_ENV
    jest.restoreAllMocks()
  })

  it("posts MessagingServiceSid + ContentSid + ContentVariables", async () => {
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    const input: SendTemplatedInput = {
      to: "0240000000",
      contentSid: "HX123",
      variables: { "1": "PG-1", "2": "GH₵40.78" },
      tag: "order-confirmation",
    }
    const res = await svc.sendTemplated(input)

    expect(res).toEqual({ sent: true, id: "SM123" })
    const body = lastBody(fetchMock)
    expect(body).toContain("MessagingServiceSid=MG123")
    expect(body).toContain("ContentSid=HX123")
    expect(body).toContain("ContentVariables=")
    expect(body).toContain("To=whatsapp%3A%2B233240000000") // whatsapp:+233…
  })

  it("prefers an API key (SK… SID + secret) over the auth token for Basic auth", async () => {
    process.env.TWILIO_API_KEY_SID = "SK999"
    process.env.TWILIO_API_KEY_SECRET = "secret"
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.sendTemplated({ to: "0240000000", contentSid: "HX123" })

    const call = (fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as unknown) as [string, any]
    const authHeader = call[1].headers.Authorization as string
    expect(authHeader.startsWith("Basic ")).toBe(true)
    const decoded = Buffer.from(authHeader.slice(6), "base64").toString()
    expect(decoded).toBe("SK999:secret") // API key, NOT AC123:tok
    // Account SID still identifies the account in the URL
    expect(call[0]).toContain("/Accounts/AC123/Messages.json")
  })

  it("falls back to AccountSid:AuthToken when no API key is set", async () => {
    delete process.env.TWILIO_API_KEY_SID
    delete process.env.TWILIO_API_KEY_SECRET
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.sendTemplated({ to: "0240000000", contentSid: "HX123" })

    const call = (fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as unknown) as [string, any]
    const decoded = Buffer.from(
      (call[1].headers.Authorization as string).slice(6),
      "base64"
    ).toString()
    expect(decoded).toBe("AC123:tok")
  })

  it("WhatsApp is enabled with an API key and no auth token", async () => {
    delete process.env.TWILIO_AUTH_TOKEN
    process.env.TWILIO_API_KEY_SID = "SK999"
    process.env.TWILIO_API_KEY_SECRET = "secret"
    const svc = makeService()
    expect(svc.isWhatsappEnabled()).toBe(true)
  })

  it("skips when WhatsApp is not enabled", async () => {
    process.env.WHATSAPP_ENABLED = "false"
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    const res = await svc.sendTemplated({ to: "0240000000", contentSid: "HX123" })
    expect(res.sent).toBe(false)
    expect(res.skipped).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("skips when SMS_PROVIDER is not twilio (even with WhatsApp creds set)", async () => {
    process.env.SMS_PROVIDER = "arkesel"
    process.env.SMS_API_KEY = "ak_test" // so the arkesel config gate is satisfied
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    expect(svc.isWhatsappEnabled()).toBe(false)
    const res = await svc.sendTemplated({ to: "0240000000", contentSid: "HX123" })
    expect(res.sent).toBe(false)
    expect(res.skipped).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("skips when contentSid is missing", async () => {
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    const res = await svc.sendTemplated({ to: "0240000000", contentSid: "" })
    expect(res.sent).toBe(false)
    expect(res.skipped).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("returns {sent:false,error} on Twilio error without throwing", async () => {
    const fetchMock = okFetch({ message: "bad template" }, 400)
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    const res = await svc.sendTemplated({ to: "0240000000", contentSid: "HX123" })
    expect(res.sent).toBe(false)
    expect(res.error).toContain("bad template")
  })

  it("skips an unparseable recipient number", async () => {
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    const res = await svc.sendTemplated({ to: "not-a-number", contentSid: "HX123" })
    expect(res.sent).toBe(false)
    expect(res.skipped).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe("SmsModuleService — order helpers route WhatsApp-first", () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    process.env.SMS_ENABLED = "true"
    process.env.SMS_PROVIDER = "twilio"
    process.env.TWILIO_ACCOUNT_SID = "AC123"
    process.env.TWILIO_AUTH_TOKEN = "tok"
    process.env.TWILIO_MESSAGING_SERVICE_SID = "MG123"
    process.env.WHATSAPP_ENABLED = "true"
  })
  afterEach(() => {
    process.env = ORIGINAL_ENV
    jest.restoreAllMocks()
  })

  it("order confirmation uses the template when enabled + SID present", async () => {
    process.env.TWILIO_CONTENT_SID_ORDER_CONFIRMATION = "HXconf"
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.sendOrderConfirmation("0240000000", {
      orderNumber: "PG-1",
      total: 40.78,
      currencyCode: "ghs",
      trackUrl: "https://x/track",
    })

    const body = lastBody(fetchMock)
    expect(body).toContain("ContentSid=HXconf")
    expect(body).toContain("ContentVariables=")
    expect(body).not.toContain("Body=") // not the free-text path
  })

  it("order confirmation falls back to free-text SMS when no Content SID", async () => {
    delete process.env.TWILIO_CONTENT_SID_ORDER_CONFIRMATION
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.sendOrderConfirmation("0240000000", { orderNumber: "PG-1" })

    const body = lastBody(fetchMock)
    expect(body).toContain("Body=") // free-text SMS
    expect(body).not.toContain("ContentSid")
  })

  it("WHATSAPP_ENABLED unset → free-text SMS (unchanged behavior)", async () => {
    delete process.env.WHATSAPP_ENABLED
    process.env.TWILIO_CONTENT_SID_ORDER_CONFIRMATION = "HXconf"
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.sendOrderConfirmation("0240000000", { orderNumber: "PG-1" })

    const body = lastBody(fetchMock)
    expect(body).toContain("Body=")
    expect(body).not.toContain("ContentSid")
  })

  it("status update maps shipped → its Content SID", async () => {
    process.env.TWILIO_CONTENT_SID_ORDER_SHIPPED = "HXship"
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.sendOrderStatusUpdate("0240000000", "shipped", {
      orderNumber: "PG-1",
      trackUrl: "https://x/track",
    })

    const body = lastBody(fetchMock)
    expect(body).toContain("ContentSid=HXship")
  })

  it("status 'processing' has no template → free-text SMS even when enabled", async () => {
    const fetchMock = okFetch()
    ;(global as any).fetch = fetchMock
    const svc = makeService()

    await svc.sendOrderStatusUpdate("0240000000", "processing", { orderNumber: "PG-1" })

    const body = lastBody(fetchMock)
    expect(body).toContain("Body=")
    expect(body).not.toContain("ContentSid")
  })
})
