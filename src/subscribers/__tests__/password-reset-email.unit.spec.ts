/**
 * Staff password-reset emails go ONLY to addresses that hold a staff (`user`)
 * account.
 *
 * Why this test exists (prod, 2026-09-16): Medusa issues a `user` reset token
 * for ANY email that has an emailpass identity — the identity is shared
 * between customers and staff — and it emits `auth.password_reset` without
 * checking a staff account sits behind it. A storefront CUSTOMER's address
 * typed into the portal's forgot-password form therefore received a staff
 * reset link, the reset rewrote the customer's storefront password, and the
 * follow-up staff sign-in produced a token with an empty actor id that the
 * portal stored as a session — every screen then rendered the
 * backend-unreachable panel.
 */
import { Modules } from "@medusajs/framework/utils"
import passwordResetEmailHandler from "../password-reset-email"

const STAFF_EMAIL = "ama@packaginggeneral.com"
const CUSTOMER_EMAIL = "shopper@example.com"

function makeContainer(opts: {
  users?: Array<{ email: string; first_name?: string | null }>
  listUsers?: jest.Mock
  emailEnabled?: boolean
  customers?: Array<{ first_name?: string | null; metadata?: Record<string, unknown> | null }>
  /** emailpass identities by email, mapped to their app_metadata. */
  identities?: Record<string, Record<string, unknown>>
  listProviderIdentities?: jest.Mock
}) {
  const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() }
  const emailSvc = {
    isEnabled: () => opts.emailEnabled ?? true,
    sendStaffPasswordReset: jest.fn().mockResolvedValue(undefined),
    sendPasswordReset: jest.fn().mockResolvedValue(undefined),
  }
  const listUsers =
    opts.listUsers ??
    jest.fn(async (filter: { email: string }) =>
      (opts.users ?? []).filter((u) => u.email === filter.email)
    )
  const listProviderIdentities =
    opts.listProviderIdentities ??
    jest.fn(async (filter: { entity_id: string }) => {
      const meta = opts.identities?.[filter.entity_id]
      return meta ? [{ auth_identity: { app_metadata: meta } }] : []
    })
  const query = { graph: jest.fn().mockResolvedValue({ data: opts.customers ?? [] }) }

  const container = {
    resolve: (key: string) => {
      switch (key) {
        case "logger":
          return logger
        case "query":
          return query
        case "email":
          return emailSvc
        case Modules.USER:
          return { listUsers }
        case Modules.AUTH:
          return { listProviderIdentities }
        default:
          throw new Error(`unexpected resolve(${key})`)
      }
    },
  }
  return { container, logger, emailSvc, listUsers }
}

function run(
  container: unknown,
  data: {
    entity_id: string
    actor_type: string
    token: string
    metadata?: Record<string, unknown>
  }
) {
  return passwordResetEmailHandler({
    event: { data, name: "auth.password_reset" },
    container,
  } as never)
}

const ORIGINAL_ADMIN_URL = process.env.ADMIN_URL

beforeEach(() => {
  process.env.ADMIN_URL = "https://admin.example.com"
})

afterAll(() => {
  process.env.ADMIN_URL = ORIGINAL_ADMIN_URL
})

describe("passwordResetEmailHandler — staff branch", () => {
  it("sends the staff reset link when a staff account holds the address", async () => {
    const { container, emailSvc } = makeContainer({
      users: [{ email: STAFF_EMAIL, first_name: "Ama" }],
    })

    await run(container, {
      entity_id: STAFF_EMAIL,
      actor_type: "user",
      token: "tok",
    })

    expect(emailSvc.sendStaffPasswordReset).toHaveBeenCalledTimes(1)
    expect(emailSvc.sendStaffPasswordReset).toHaveBeenCalledWith({
      email: STAFF_EMAIL,
      resetUrl: "https://admin.example.com/reset-password?token=tok",
      firstName: "Ama",
    })
  })

  // ⚠ The regression. A customer-only address must get NOTHING from the
  // staff branch — not the staff email, and not the customer one either
  // (this event was for actor_type `user`; the storefront flow raises its own).
  it("sends nothing when no staff account holds the address", async () => {
    const { container, emailSvc, logger } = makeContainer({ users: [] })

    await run(container, {
      entity_id: CUSTOMER_EMAIL,
      actor_type: "user",
      token: "tok",
    })

    expect(emailSvc.sendStaffPasswordReset).not.toHaveBeenCalled()
    expect(emailSvc.sendPasswordReset).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledTimes(1)
    // The token is a credential — the log line must never carry it.
    expect(String(logger.warn.mock.calls[0][0])).not.toContain("tok")
  })

  // Fail CLOSED: with the lookup unavailable we cannot know the address is
  // staff, and mailing a customer a staff link is the bug this guards against.
  it("sends nothing when the staff lookup itself fails", async () => {
    const { container, emailSvc, logger } = makeContainer({
      listUsers: jest.fn().mockRejectedValue(new Error("db down")),
    })

    await run(container, {
      entity_id: STAFF_EMAIL,
      actor_type: "user",
      token: "tok",
    })

    expect(emailSvc.sendStaffPasswordReset).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it("still refuses to send with ADMIN_URL unset, even for a staff address", async () => {
    process.env.ADMIN_URL = ""
    const { container, emailSvc, logger } = makeContainer({
      users: [{ email: STAFF_EMAIL }],
    })

    await run(container, {
      entity_id: STAFF_EMAIL,
      actor_type: "user",
      token: "tok",
    })

    expect(emailSvc.sendStaffPasswordReset).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })
})

describe("passwordResetEmailHandler — customer link follows the storefront (2026-09-24)", () => {
  const ORIGINAL = process.env.FRONTEND_URL
  beforeEach(() => {
    process.env.FRONTEND_URL =
      "https://www.packaginggeneral.com,https://app.packaginggeneral.com"
  })
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.FRONTEND_URL
    else process.env.FRONTEND_URL = ORIGINAL
  })

  const resetUrlOf = (emailSvc: { sendPasswordReset: jest.Mock }) =>
    emailSvc.sendPasswordReset.mock.calls[0][0].resetUrl as string

  it("uses the storefront the reset was requested from", async () => {
    const { container, emailSvc } = makeContainer({})
    await run(container, {
      entity_id: CUSTOMER_EMAIL,
      actor_type: "customer",
      token: "tok",
      metadata: { storefront_url: "https://app.packaginggeneral.com" },
    })
    expect(resetUrlOf(emailSvc).startsWith("https://app.packaginggeneral.com/reset-password?token=tok")).toBe(true)
    expect(emailSvc.sendPasswordReset.mock.calls[0][0].site_url).toBe(
      "https://app.packaginggeneral.com"
    )
  })

  it("falls back to the storefront the account was made on", async () => {
    const { container, emailSvc } = makeContainer({
      customers: [{ first_name: "Ama", metadata: { storefront_url: "https://app.packaginggeneral.com" } }],
    })
    await run(container, { entity_id: CUSTOMER_EMAIL, actor_type: "customer", token: "tok" })
    expect(resetUrlOf(emailSvc).startsWith("https://app.packaginggeneral.com/")).toBe(true)
  })

  it("never links to a storefront outside FRONTEND_URL", async () => {
    const { container, emailSvc } = makeContainer({})
    await run(container, {
      entity_id: CUSTOMER_EMAIL,
      actor_type: "customer",
      token: "tok",
      metadata: { storefront_url: "https://evil.example" },
    })
    expect(resetUrlOf(emailSvc).startsWith("https://www.packaginggeneral.com/")).toBe(true)
  })
})

describe("customer reset for an admin-only login (2026-10-06)", () => {
  it("sends nothing to an admin email typed into the storefront's forgot-password form", async () => {
    const { container, emailSvc, logger } = makeContainer({
      identities: { [STAFF_EMAIL]: { user_id: "user_1" } },
    })
    await run(container, { entity_id: STAFF_EMAIL, actor_type: "customer", token: "t" })
    expect(emailSvc.sendPasswordReset).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("admin-only login"))
  })

  it("still sends to a customer, and to a login linked to both", async () => {
    const { container, emailSvc } = makeContainer({
      identities: {
        [CUSTOMER_EMAIL]: { customer_id: "cus_1" },
        [STAFF_EMAIL]: { user_id: "user_1", customer_id: "cus_2" },
      },
    })
    await run(container, { entity_id: CUSTOMER_EMAIL, actor_type: "customer", token: "t" })
    await run(container, { entity_id: STAFF_EMAIL, actor_type: "customer", token: "t" })
    expect(emailSvc.sendPasswordReset).toHaveBeenCalledTimes(2)
  })

  it("fails CLOSED when the login can't be looked up", async () => {
    const { container, emailSvc } = makeContainer({
      listProviderIdentities: jest.fn().mockRejectedValue(new Error("db down")),
    })
    await run(container, { entity_id: CUSTOMER_EMAIL, actor_type: "customer", token: "t" })
    expect(emailSvc.sendPasswordReset).not.toHaveBeenCalled()
  })
})
