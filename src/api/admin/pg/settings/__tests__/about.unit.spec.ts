import {
  ABOUT_FEATURE_COUNT,
  ABOUT_KEY,
  ABOUT_STAGE_COUNT,
  DEFAULT_ABOUT,
  normalizeAbout,
  readAbout,
  validateAbout,
  withFounderPhoto,
  type AboutContent,
} from "../about"

const ORIGIN = "https://media.packaginggeneral.com"

const goodAbout = (): AboutContent =>
  JSON.parse(JSON.stringify(DEFAULT_ABOUT)) as AboutContent

describe("validateAbout", () => {
  it("accepts the default content", () => {
    expect(validateAbout(DEFAULT_ABOUT)).toEqual([])
  })

  it("rejects non-object input whole", () => {
    for (const input of [undefined, null, "text", 42, []]) {
      expect(validateAbout(input).length).toBeGreaterThan(0)
    }
  })

  it("reports a missing section by name", () => {
    const about = goodAbout() as unknown as Record<string, unknown>
    delete about.founder
    const errors = validateAbout(about)
    expect(errors.some((e) => e.field === "founder")).toBe(true)
  })

  it("rejects empty or whitespace text fields", () => {
    const about = goodAbout()
    about.hero.title = "   "
    about.journey.heading = ""
    const errors = validateAbout(about)
    expect(errors.some((e) => e.field === "hero.title")).toBe(true)
    expect(errors.some((e) => e.field === "journey.heading")).toBe(true)
  })

  it("rejects text over its length ceiling", () => {
    const about = goodAbout()
    about.intro.body = "x".repeat(5_001)
    const errors = validateAbout(about)
    expect(errors.some((e) => e.field === "intro.body")).toBe(true)
  })

  it(`requires exactly ${ABOUT_FEATURE_COUNT} feature cards`, () => {
    for (const features of [
      [],
      DEFAULT_ABOUT.intro.features.slice(0, 2),
      [...DEFAULT_ABOUT.intro.features, { title: "Extra", body: "Card" }],
    ]) {
      const about = goodAbout()
      about.intro.features = features
      const errors = validateAbout(about)
      expect(errors.some((e) => e.field === "intro.features")).toBe(true)
    }
  })

  it("validates each feature card's own fields", () => {
    const about = goodAbout()
    about.intro.features[1] = { title: "", body: "x".repeat(601) }
    const errors = validateAbout(about)
    expect(errors.some((e) => e.field === "intro.features.1.title")).toBe(true)
    expect(errors.some((e) => e.field === "intro.features.1.body")).toBe(true)
  })

  it(`requires exactly ${ABOUT_STAGE_COUNT} journey stages, each non-empty`, () => {
    const short = goodAbout()
    short.journey.stages = ["Ghana — Now"]
    expect(
      validateAbout(short).some((e) => e.field === "journey.stages")
    ).toBe(true)

    const blank = goodAbout()
    blank.journey.stages = ["Ghana — Now", "  ", "Pan-Africa — Vision"]
    expect(
      validateAbout(blank).some((e) => e.field === "journey.stages.1")
    ).toBe(true)
  })

  describe("founder photo URL", () => {
    it("accepts empty (the built-in photo) with or without an origin rule", () => {
      const about = goodAbout()
      about.founder.photo_url = ""
      expect(validateAbout(about)).toEqual([])
      expect(validateAbout(about, { mediaOrigin: ORIGIN })).toEqual([])
    })

    it("enforces the media origin on writes only", () => {
      const about = goodAbout()
      about.founder.photo_url = "https://evil.test/photo.jpg"
      // Read path (no origin): stored content keeps serving.
      expect(validateAbout(about)).toEqual([])
      // Write path: refused.
      expect(
        validateAbout(about, { mediaOrigin: ORIGIN }).some(
          (e) => e.field === "founder.photo_url"
        )
      ).toBe(true)
    })

    it("accepts our own media URLs on writes, exact-origin matched", () => {
      const about = goodAbout()
      about.founder.photo_url = `${ORIGIN}/about/founder-abc.jpg`
      expect(validateAbout(about, { mediaOrigin: ORIGIN })).toEqual([])

      // startsWith would accept this lookalike host; the URL parse must not.
      about.founder.photo_url =
        "https://media.packaginggeneral.com.evil.test/founder.jpg"
      expect(
        validateAbout(about, { mediaOrigin: ORIGIN }).some(
          (e) => e.field === "founder.photo_url"
        )
      ).toBe(true)
    })

    it("rejects a non-string photo_url", () => {
      const about = goodAbout() as unknown as {
        founder: Record<string, unknown>
      }
      about.founder.photo_url = 42
      expect(
        validateAbout(about).some((e) => e.field === "founder.photo_url")
      ).toBe(true)
    })
  })
})

describe("readAbout", () => {
  it("serves the default with customized=false when nothing is stored", () => {
    for (const metadata of [null, {}, { other_key: true }]) {
      const about = readAbout(metadata as Record<string, unknown> | null)
      expect(about.customized).toBe(false)
      expect(about.hero).toEqual(DEFAULT_ABOUT.hero)
      expect(about.journey.stages).toEqual(DEFAULT_ABOUT.journey.stages)
    }
  })

  it("serves stored content with customized=true", () => {
    const stored = goodAbout()
    stored.hero.title = "A new hero title"
    const about = readAbout({ [ABOUT_KEY]: stored })
    expect(about.customized).toBe(true)
    expect(about.hero.title).toBe("A new hero title")
  })

  it("ignores malformed stored content WHOLE (half a page is worse than the default)", () => {
    const stored = goodAbout() as unknown as Record<string, unknown>
    delete stored.journey
    const about = readAbout({ [ABOUT_KEY]: stored })
    expect(about.customized).toBe(false)
    expect(about.hero).toEqual(DEFAULT_ABOUT.hero)
  })

  it("keeps serving a stored photo URL regardless of today's media origin", () => {
    const stored = goodAbout()
    stored.founder.photo_url = "https://old-media.example.com/founder.jpg"
    const about = readAbout({ [ABOUT_KEY]: stored })
    expect(about.customized).toBe(true)
    expect(about.founder.photo_url).toBe(
      "https://old-media.example.com/founder.jpg"
    )
  })
})

describe("normalizeAbout", () => {
  it("re-picks known fields and drops unknown keys", () => {
    const input = goodAbout() as unknown as Record<string, unknown>
    input.extra = "nope"
    ;(input.hero as Record<string, unknown>).injected = "nope"
    ;((input.intro as Record<string, unknown>).features as unknown[])[0] = {
      title: "T",
      body: "B",
      injected: "nope",
    }
    const out = normalizeAbout(input as unknown as AboutContent)
    expect("extra" in out).toBe(false)
    expect("injected" in out.hero).toBe(false)
    expect(out.intro.features[0]).toEqual({ title: "T", body: "B" })
  })
})

describe("withFounderPhoto", () => {
  it("puts the photo on the default content when nothing is stored", () => {
    const next = withFounderPhoto(null, `${ORIGIN}/about/founder-01J.jpg`)
    expect(next.founder.photo_url).toBe(`${ORIGIN}/about/founder-01J.jpg`)
    expect(next.founder.name).toBe(DEFAULT_ABOUT.founder.name)
    expect(next.hero).toEqual(DEFAULT_ABOUT.hero)
    // Write shape only — `customized` is derived on read, never stored.
    expect("customized" in next).toBe(false)
  })

  it("keeps an admin's edits and only swaps the photo", () => {
    const stored = goodAbout()
    stored.hero.title = "Edited title"
    stored.founder.bio = "Edited bio"
    stored.founder.photo_url = "https://old-media.example.com/founder.jpg"
    const next = withFounderPhoto(
      { [ABOUT_KEY]: stored, platform_fee: { pct: 0 } },
      `${ORIGIN}/about/founder-01J.jpg`
    )
    expect(next.hero.title).toBe("Edited title")
    expect(next.founder.bio).toBe("Edited bio")
    expect(next.founder.photo_url).toBe(`${ORIGIN}/about/founder-01J.jpg`)
    expect(validateAbout(next, { mediaOrigin: ORIGIN })).toEqual([])
  })

  it("falls back to the default text WHOLE when the stored content is malformed", () => {
    const next = withFounderPhoto(
      { [ABOUT_KEY]: { hero: { title: "only a title" } } },
      `${ORIGIN}/about/founder-01J.jpg`
    )
    expect(next.intro.features).toHaveLength(ABOUT_FEATURE_COUNT)
    expect(next.founder.photo_url).toBe(`${ORIGIN}/about/founder-01J.jpg`)
  })
})
