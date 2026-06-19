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
    expect(body).toContain("To=%2B233240000000") // +233…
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
