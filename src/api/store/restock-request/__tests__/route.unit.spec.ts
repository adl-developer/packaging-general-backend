import { EMAIL_MODULE } from "../../../../modules/email"
import { adminRoleEmailsFrom } from "../../../../utils/admin-recipients"
import {
  contactCustomerMailto,
  renderRestockRequestEmail,
} from "../../../../modules/email/templates/restock-request"
import { POST, availableUnits, variantLabel } from "../route"

const VARIANT = {
  id: "variant_1",
  title: "Large / Kraft",
  sku: "EB-L-K",
  manage_inventory: true,
  product: { title: "Everyday Box", status: "published" },
  options: [
    { value: "378 × 287 × 272 mm", option: { title: "Dimensions" } },
  ],
  inventory: [
    {
      location_levels: [{ stocked_quantity: 800 }, { stocked_quantity: 50 }],
      reservation_items: [{ quantity: 60 }],
    },
  ],
}

const BODY = {
  variant_id: "variant_1",
  quantity: 1000,
  name: "Ama Mensah",
  email: "ama@shop.gh",
  phone: "+233 24 123 4567",
  page_url: "https://www.packaginggeneral.com/products/everyday-box",
}

function makeCtx(opts: { variant?: unknown; users?: unknown[]; sent?: boolean; enabled?: boolean }) {
  const emailSvc = {
    isEnabled: () => opts.enabled ?? true,
    send: jest.fn().mockResolvedValue(opts.sent === false ? { sent: false, error: "smtp" } : { sent: true, messageId: "m1" }),
  }
  const query = {
    graph: jest.fn(async ({ entity }: { entity: string }) => {
      if (entity === "product_variant") return { data: opts.variant === null ? [] : [opts.variant ?? VARIANT] }
      if (entity === "user") {
        return {
          data: opts.users ?? [
            { email: "boss@packaginggeneral.com", metadata: { role: "super-admin" } },
            { email: "admin@packaginggeneral.com", metadata: { role: "admin" } },
            { email: "orders@packaginggeneral.com", metadata: { role: "order-manager" } },
            { email: "gone@packaginggeneral.com", metadata: { role: "admin" }, deleted_at: "2026-01-01" },
          ],
        }
      }
      return { data: [] }
    }),
  }
  const req = {
    validatedBody: BODY,
    scope: {
      resolve: (key: string) => {
        if (key === "query") return query
        if (key === "logger") return { info: jest.fn(), error: jest.fn() }
        if (key === EMAIL_MODULE) return emailSvc
        throw new Error(`unexpected resolve(${key})`)
      },
    },
  }
  const res = { status: jest.fn(), json: jest.fn() }
  res.status.mockReturnValue(res)
  return { req, res, emailSvc }
}

describe("POST /store/restock-request", () => {
  it("emails admins and super admins (not order managers) with Reply-To the customer", async () => {
    const { req, res, emailSvc } = makeCtx({})
    await POST(req as never, res as never)
    const sent = emailSvc.send.mock.calls[0][0]
    expect(sent.to).toEqual(["boss@packaginggeneral.com", "admin@packaginggeneral.com"])
    expect(sent.replyTo).toBe("ama@shop.gh")
    expect(sent.subject).toContain("1,000")
    expect(sent.subject).toContain("Everyday Box")
    expect(sent.html).toContain("Ama Mensah")
    expect(sent.html).toContain("+233 24 123 4567")
    expect(sent.html).toContain("790 available") // 850 stocked − 60 reserved
    expect(res.json).toHaveBeenCalledWith({ sent: true })
  })

  it("answers 503 (no false confirmation) when the email isn't delivered", async () => {
    const { req, res } = makeCtx({ sent: false })
    await POST(req as never, res as never)
    expect(res.status).toHaveBeenCalledWith(503)
  })

  it("answers 503 when there are no admin recipients", async () => {
    const { req, res, emailSvc } = makeCtx({ users: [{ email: "o@pg.com", metadata: { role: "order-manager" } }] })
    await POST(req as never, res as never)
    expect(emailSvc.send).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(503)
  })

  it("404s an unknown or unpublished variant", async () => {
    const { req, res } = makeCtx({ variant: null })
    await expect(POST(req as never, res as never)).rejects.toThrow("no longer available")
    const draft = makeCtx({ variant: { ...VARIANT, product: { title: "X", status: "draft" } } })
    await expect(POST(draft.req as never, draft.res as never)).rejects.toThrow("no longer available")
  })
})

describe("helpers", () => {
  it("variantLabel prefers option pairs, drops the default title", () => {
    expect(variantLabel(VARIANT)).toBe("Dimensions: 378 × 287 × 272 mm")
    expect(variantLabel({ id: "v", title: "Default variant", options: [] })).toBeNull()
    expect(variantLabel({ id: "v", title: "Small", options: [] })).toBe("Small")
  })

  it("availableUnits = stocked − reserved, null when untracked", () => {
    expect(availableUnits(VARIANT)).toBe(790)
    expect(availableUnits({ ...VARIANT, manage_inventory: false })).toBeNull()
    expect(availableUnits({ id: "v", inventory: [] })).toBeNull()
  })

  it("admin recipients include the SUPER_ADMIN_EMAILS bootstrap", () => {
    expect(
      adminRoleEmailsFrom(
        [
          { email: "Boot@PG.com", metadata: null },
          { email: "om@pg.com", metadata: { role: "order-manager" } },
        ],
        ["boot@pg.com"]
      )
    ).toEqual(["Boot@PG.com"])
  })
})

describe("renderRestockRequestEmail", () => {
  const input = {
    customer: { name: "Ama <b>", email: "ama@shop.gh", phone: "+233 24 123 4567" },
    productTitle: "Everyday Box",
    variantLabel: "Dimensions: 378 × 287 × 272 mm",
    sku: "EB-L-K",
    requested: 1000,
    available: 790,
  }

  it("has both CTAs and escapes customer input", () => {
    const saved = process.env.ADMIN_URL
    process.env.ADMIN_URL = "https://admin.packaginggeneral.com"
    try {
      const { html, text } = renderRestockRequestEmail(input)
      expect(html).toContain('href="https://admin.packaginggeneral.com/inventory"')
      expect(html).toContain("Update Inventory")
      expect(html).toContain("Contact Customer")
      expect(html).toContain("mailto:ama%40shop.gh?subject=")
      expect(html).not.toContain("Ama <b>")
      expect(html).toContain("Ama &lt;b&gt;")
      expect(text).toContain("Units requested: 1,000")
      expect(text).toContain("In stock now: 790 available")
      expect(`${html}${text}`).not.toContain("—")
    } finally {
      if (saved === undefined) delete process.env.ADMIN_URL
      else process.env.ADMIN_URL = saved
    }
  })

  it("the contact mailto is addressed to the customer and names the request", () => {
    const url = contactCustomerMailto(input)
    expect(url.startsWith("mailto:ama%40shop.gh?")).toBe(true)
    const body = decodeURIComponent(url.split("body=")[1])
    expect(body).toContain("1,000 units of Everyday Box (Dimensions: 378 × 287 × 272 mm)")
  })
})
