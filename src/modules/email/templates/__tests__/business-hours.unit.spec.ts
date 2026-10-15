import {
  defaultBusinessHours,
  type BusinessHours,
} from "../../../../api/admin/pg/settings/site-content"
import { businessHoursLines } from "../../../../utils/business-hours-lines"
import { createBusinessHoursSource } from "../../business-hours-source"
import { renderBrandedEmail, withBusinessHours } from "../base"

/** What prod Settings held on 2026-10-15: weekdays 8-5, Saturday closed. */
function savedWeekdaysOnly(): BusinessHours {
  const day = { open: true, from: "08:00", to: "17:00" }
  return {
    monday: { ...day },
    tuesday: { ...day },
    wednesday: { ...day },
    thursday: { ...day },
    friday: { ...day },
    saturday: { open: false, from: "09:00", to: "14:00" },
    sunday: { open: false, from: "", to: "" },
  }
}

const storeWith = (hours: unknown) => ({
  graph: jest.fn().mockResolvedValue({
    data: [{ id: "store_1", metadata: { pg_business_hours: hours } }],
  }),
})

describe("businessHoursLines", () => {
  it("groups consecutive same-hours days and drops closed days", () => {
    expect(businessHoursLines(savedWeekdaysOnly())).toEqual([
      "Mon - Fri: 8:00 AM - 5:00 PM (GMT)",
    ])
  })

  it("matches the storefront footer's static lines for the defaults", () => {
    expect(businessHoursLines(defaultBusinessHours())).toEqual([
      "Mon - Fri: 8:00 AM - 6:00 PM (GMT)",
      "Sat: 9:00 AM - 2:00 PM (GMT)",
    ])
  })

  it("splits a run when one day's hours differ", () => {
    const hours = savedWeekdaysOnly()
    hours.wednesday = { open: true, from: "10:00", to: "12:30" }
    expect(businessHoursLines(hours)).toEqual([
      "Mon - Tue: 8:00 AM - 5:00 PM (GMT)",
      "Wed: 10:00 AM - 12:30 PM (GMT)",
      "Thu - Fri: 8:00 AM - 5:00 PM (GMT)",
    ])
  })
})

describe("email footer business hours", () => {
  it("renders the default hours inside replaceable markers", () => {
    const html = renderBrandedEmail({ title: "T", bodyHtml: "<p>b</p>" })
    expect(html).toContain("Business Hours")
    expect(html).toContain(
      "Mon - Fri: 8:00 AM - 6:00 PM (GMT) · Sat: 9:00 AM - 2:00 PM (GMT)"
    )
  })

  it("swaps in the saved hours, so Saturday disappears when closed", () => {
    const html = withBusinessHours(
      renderBrandedEmail({ title: "T", bodyHtml: "<p>b</p>" }),
      businessHoursLines(savedWeekdaysOnly())
    )
    expect(html).toContain("Mon - Fri: 8:00 AM - 5:00 PM (GMT)")
    expect(html).not.toContain("6:00 PM")
    expect(html).not.toContain("Sat:")
  })

  it("leaves html without the markers untouched", () => {
    expect(withBusinessHours("<p>hi</p>", ["Mon: 1"])).toBe("<p>hi</p>")
  })

  it("keeps the default when given no lines", () => {
    const html = renderBrandedEmail({ title: "T", bodyHtml: "" })
    expect(withBusinessHours(html, [])).toBe(html)
  })
})

describe("createBusinessHoursSource", () => {
  it("reads the saved hours from store metadata", async () => {
    const query = storeWith(savedWeekdaysOnly())
    const source = createBusinessHoursSource(async () => query)
    expect(await source.lines()).toEqual(["Mon - Fri: 8:00 AM - 5:00 PM (GMT)"])
  })

  it("caches within the TTL and re-reads after it", async () => {
    const query = storeWith(savedWeekdaysOnly())
    let now = 1_000
    const source = createBusinessHoursSource(async () => query, {
      ttlMs: 60_000,
      now: () => now,
    })
    await source.lines()
    await source.lines()
    expect(query.graph).toHaveBeenCalledTimes(1)
    now += 60_001
    await source.lines()
    expect(query.graph).toHaveBeenCalledTimes(2)
  })

  it("keeps the last good lines when a later read fails", async () => {
    const query = storeWith(savedWeekdaysOnly())
    let now = 0
    const source = createBusinessHoursSource(async () => query, {
      ttlMs: 10,
      now: () => now,
    })
    const good = await source.lines()
    query.graph.mockRejectedValueOnce(new Error("db down"))
    now += 11
    expect(await source.lines()).toEqual(good)
  })

  it("returns null (default footer) when nothing was ever read", async () => {
    const source = createBusinessHoursSource(async () => {
      throw new Error("no container")
    })
    expect(await source.lines()).toBeNull()
  })

  it("serves a just-saved week immediately via prime()", async () => {
    const query = storeWith(defaultBusinessHours())
    const source = createBusinessHoursSource(async () => query)
    await source.lines()
    source.prime(savedWeekdaysOnly())
    expect(await source.lines()).toEqual(["Mon - Fri: 8:00 AM - 5:00 PM (GMT)"])
  })
})
