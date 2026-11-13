import EmailModuleService from "../service"

// The two money alerts go to EMAIL_ADMIN_RECIPIENT AND every portal Admin
// (2026-10-08). `send` is stubbed: this checks who, not SMTP.
describe("money alerts reach EMAIL_ADMIN_RECIPIENT + admins", () => {
  const OLD = process.env.EMAIL_ADMIN_RECIPIENT
  afterEach(() => {
    process.env.EMAIL_ADMIN_RECIPIENT = OLD
  })

  function service() {
    const svc = new EmailModuleService({ logger: { warn: jest.fn() } as any })
    const send = jest.fn().mockResolvedValue({ sent: true })
    ;(svc as any).send = send
    return { svc, send }
  }

  it("merges and de-duplicates (case-insensitive)", async () => {
    process.env.EMAIL_ADMIN_RECIPIENT = "dev@x.com; ops@x.com"
    const { svc, send } = service()
    await svc.sendOrderCompletionFailedAlert({
      reference: "ref1",
      cart_id: "cart_1",
      also_to: ["Ops@x.com", "admin@pg.com", " "],
    })
    expect(send.mock.calls[0][0].to).toEqual(["dev@x.com", "ops@x.com", "admin@pg.com"])
  })

  it("still sends to admins when EMAIL_ADMIN_RECIPIENT is unset", async () => {
    delete process.env.EMAIL_ADMIN_RECIPIENT
    const { svc, send } = service()
    await svc.sendCancelFailedAfterRefundAlert({
      order_id: "order_1",
      order_number: "PG-ORD-7K2M9Q",
      refunded_amount: 10,
      currency_code: "ghs",
      reason: "boom",
      actor_name: "Ama",
      also_to: ["admin@pg.com"],
    } as any)
    expect(send.mock.calls[0][0].to).toEqual(["admin@pg.com"])
  })

  it("drops the alert (no throw) with no recipients at all", async () => {
    delete process.env.EMAIL_ADMIN_RECIPIENT
    const { svc, send } = service()
    const res = await svc.sendOrderCompletionFailedAlert({ reference: "r", cart_id: "c" })
    expect(res.sent).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })
})
