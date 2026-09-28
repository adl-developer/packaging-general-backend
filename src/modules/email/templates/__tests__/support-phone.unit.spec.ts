import {
  SUPPORT_PHONE,
  SUPPORT_PHONE_DISPLAY,
  SUPPORT_WHATSAPP_URL,
  contactLine,
  renderBrandedEmail,
  renderPlainText,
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

  it("plain-text footer carries the number", () => {
    expect(renderPlainText({ title: "T", body: "b" })).toContain(
      "Call or WhatsApp: +233 59 120 7616"
    )
  })
})
