import {
  FeedbackBodySchema,
  feedbackHeadline,
  feedbackRecipients,
  DEFAULT_FEEDBACK_RECIPIENTS,
  MAX_CONTEXT_BYTES,
} from "../validators"
import { renderFeedbackEmail } from "../../../../modules/email/templates/feedback"

describe("FeedbackBodySchema", () => {
  const valid = {
    title: "Cart total looks wrong",
    message: "Added 3 cartons, total shows 0.",
    context: { page: { url: "https://x/cart" } },
  }

  it("accepts a title, message and context object", () => {
    const r = FeedbackBodySchema.safeParse(valid)
    expect(r.success).toBe(true)
  })

  it("rejects a blank message; the title is optional (2026-09-29)", () => {
    expect(FeedbackBodySchema.safeParse({ ...valid, message: "   " }).success).toBe(false)
    const noTitle = FeedbackBodySchema.safeParse({ ...valid, title: "   " })
    expect(noTitle.success).toBe(true)
    expect(noTitle.success && noTitle.data.title).toBeUndefined()
    const { title: _t, ...withoutTitle } = valid
    expect(FeedbackBodySchema.safeParse(withoutTitle).success).toBe(true)
  })

  it("caps title at 120 and message at 5000 characters", () => {
    expect(
      FeedbackBodySchema.safeParse({ ...valid, title: "x".repeat(121) }).success
    ).toBe(false)
    expect(
      FeedbackBodySchema.safeParse({ ...valid, message: "x".repeat(5001) }).success
    ).toBe(false)
  })

  it("context is optional but, when given, must be an object under the byte cap", () => {
    expect(FeedbackBodySchema.safeParse({ message: "m" }).success).toBe(true)
    expect(
      FeedbackBodySchema.safeParse({ ...valid, context: "not an object" }).success
    ).toBe(false)
    const huge = { blob: "x".repeat(MAX_CONTEXT_BYTES + 1) }
    expect(FeedbackBodySchema.safeParse({ ...valid, context: huge }).success).toBe(false)
  })

  it("accepts an optional reporter email and rejects a malformed one", () => {
    expect(
      FeedbackBodySchema.safeParse({ ...valid, reporter: { email: "a@b.co" } }).success
    ).toBe(true)
    expect(
      FeedbackBodySchema.safeParse({ ...valid, reporter: { email: "nope" } }).success
    ).toBe(false)
  })
})

describe("feedbackRecipients", () => {
  const prev = process.env.FEEDBACK_RECIPIENTS
  afterEach(() => {
    if (prev === undefined) delete process.env.FEEDBACK_RECIPIENTS
    else process.env.FEEDBACK_RECIPIENTS = prev
  })

  it("defaults to the four team addresses", () => {
    delete process.env.FEEDBACK_RECIPIENTS
    expect(feedbackRecipients()).toEqual(DEFAULT_FEEDBACK_RECIPIENTS)
    expect(DEFAULT_FEEDBACK_RECIPIENTS).toEqual([
      "stephen@authordigitallabs.com",
      "rachael@authordigitallabs.com",
      "developer@packaginggeneral.com",
      "hello@packaginggeneral.com",
    ])
  })

  it("reads a comma-separated env override, trimming and dropping blanks", () => {
    process.env.FEEDBACK_RECIPIENTS = " a@x.com, b@y.com ,, "
    expect(feedbackRecipients()).toEqual(["a@x.com", "b@y.com"])
  })

  it("falls back to the defaults when the override is all blanks", () => {
    process.env.FEEDBACK_RECIPIENTS = " , "
    expect(feedbackRecipients()).toEqual(DEFAULT_FEEDBACK_RECIPIENTS)
  })
})

describe("renderFeedbackEmail", () => {
  const input = {
    title: "Cart total <wrong>",
    message: "Line one\nLine two & more",
    context: {
      page: { url: "https://app.example.com/cart", path: "/cart" },
      session: { cartId: "cart_1", lineCount: 3 },
      errors: [{ kind: "console.error", message: "boom" }],
    },
    reporter: { email: "shopper@example.com", customerId: "cus_1" },
    receivedAt: "2026-09-22T10:00:00.000Z",
  }

  it("prefixes the subject and escapes HTML in the body", () => {
    const { subject, html } = renderFeedbackEmail(input)
    expect(subject).toBe("[Storefront feedback] Cart total <wrong>")
    expect(html).toContain("Cart total &lt;wrong&gt;")
    expect(html).not.toContain("Cart total <wrong>")
    expect(html).toContain("Line one<br>Line two &amp; more")
  })

  it("names the reporter and the received time", () => {
    const { html, text } = renderFeedbackEmail(input)
    expect(html).toContain("shopper@example.com")
    expect(text).toContain("shopper@example.com")
    expect(text).toContain("2026-09-22T10:00:00.000Z")
  })

  it("lists every top-level context section and includes the raw JSON", () => {
    const { html, text } = renderFeedbackEmail(input)
    expect(html).toContain("https://app.example.com/cart")
    expect(html).toContain("cart_1")
    expect(html).toContain("&quot;kind&quot;: &quot;console.error&quot;")
    expect(text).toContain('"cartId": "cart_1"')
  })

  it("says so when the reporter is anonymous and the context is empty", () => {
    const { html, text } = renderFeedbackEmail({
      title: "t",
      message: "m",
      context: {},
      reporter: null,
      receivedAt: input.receivedAt,
    })
    expect(html).toContain("Anonymous")
    expect(text).toContain("Anonymous")
    expect(text).toContain("No context was captured")
  })
})

describe("contact details (2026-09-28: Name / Phone / Email, all optional)", () => {
  const base = { message: "m" }

  it("accepts none, some or all of them; blanks count as not given", () => {
    expect(FeedbackBodySchema.safeParse(base).success).toBe(true)
    const r = FeedbackBodySchema.safeParse({
      ...base,
      contact: { name: "Ama", phone: "", email: "  " },
    })
    expect(r.success).toBe(true)
    expect(r.success && r.data.contact).toEqual({ name: "Ama" })
    expect(
      FeedbackBodySchema.safeParse({
        ...base,
        contact: { name: "Ama Mensah", phone: "+233 24 123 4567", email: "ama@shop.gh" },
      }).success
    ).toBe(true)
  })

  it("rejects a malformed email or phone", () => {
    expect(FeedbackBodySchema.safeParse({ ...base, contact: { email: "ama@" } }).success).toBe(false)
    expect(FeedbackBodySchema.safeParse({ ...base, contact: { phone: "call me" } }).success).toBe(false)
  })

  it("the team email lists what was typed and marks the rest '-'", () => {
    const { html, text } = renderFeedbackEmail({
      title: "Broken button",
      message: "It does nothing",
      context: {},
      reporter: null,
      contact: { name: "Ama Mensah", phone: "0241234567" },
      receivedAt: "2026-09-28T01:00:00.000Z",
    })
    expect(html).toContain("Ama Mensah")
    expect(html).toContain("0241234567")
    expect(text).toContain("Name: Ama Mensah")
    expect(text).toContain("Phone: 0241234567")
    expect(text).toContain("Email: -")
  })
})

describe("feedbackHeadline", () => {
  it("uses the title when one was given", () => {
    expect(feedbackHeadline("Checkout broke", "details")).toBe("Checkout broke")
  })

  it("falls back to the message's first non-blank line", () => {
    expect(feedbackHeadline(undefined, "\n  Pay button spins  \nmore")).toBe("Pay button spins")
  })

  it("shortens a long first line to 60 characters", () => {
    const h = feedbackHeadline(undefined, "word ".repeat(40))
    expect(h.length).toBeLessThanOrEqual(60)
    expect(h.endsWith("...")).toBe(true)
  })
})
