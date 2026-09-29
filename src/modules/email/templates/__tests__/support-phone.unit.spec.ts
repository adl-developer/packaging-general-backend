import {
  SUPPORT_PHONE,
  SUPPORT_PHONE_DISPLAY,
  SUPPORT_WHATSAPP_URL,
  contactLine,
  renderBrandedEmail,
  renderPlainText,
  supportEmail,
} from "../base"

describe("support phone in emails", () => {
  it("is the official Packaging General line", () => {
    expect(SUPPORT_PHONE).toBe("+233591207616")
    expect(SUPPORT_PHONE_DISPLAY.replace(/\s/g, "")).toBe(SUPPORT_PHONE)
    expect(SUPPORT_WHATSAPP_URL).toBe("https://wa.me/233591207616")
  })

  it("closing contact line offers call or WhatsApp", () => {
    for (const center of [false, true]) {
      const html = contactLine(center)
      expect(html).toContain('href="tel:+233591207616"')
      expect(html).toContain("+233 59 120 7616")
    }
  })

  it("branded footer links the phone and the WhatsApp chat", () => {
    const html = renderBrandedEmail({ title: "T", bodyHtml: "<p>b</p>" })
    expect(html).toContain('href="tel:+233591207616"')
    expect(html).toContain('href="https://wa.me/233591207616"')
  })

  it("shows hello@ as the contact email, even when replies go elsewhere", () => {
    const saved = { s: process.env.EMAIL_SUPPORT_ADDRESS, r: process.env.EMAIL_REPLY_TO }
    delete process.env.EMAIL_SUPPORT_ADDRESS
    process.env.EMAIL_REPLY_TO = "info@packaginggeneral.com"
    try {
      expect(supportEmail()).toBe("hello@packaginggeneral.com")
      const html = renderBrandedEmail({ title: "T", bodyHtml: contactLine() })
      expect(html).toContain("mailto:hello@packaginggeneral.com")
      expect(html).not.toContain("info@packaginggeneral.com")
      expect(html).not.toContain("support@packaginggeneral.com")
    } finally {
      if (saved.s === undefined) delete process.env.EMAIL_SUPPORT_ADDRESS
      else process.env.EMAIL_SUPPORT_ADDRESS = saved.s
      if (saved.r === undefined) delete process.env.EMAIL_REPLY_TO
      else process.env.EMAIL_REPLY_TO = saved.r
    }
  })

  it("plain-text footer carries the number", () => {
    expect(renderPlainText({ title: "T", body: "b" })).toContain(
      "Call or WhatsApp: +233 59 120 7616"
    )
  })
})
