/**
 * About Us page content — pure rules for the admin portal's Settings → About
 * Us Page section, and for the storefront's /about page.
 *
 * Lives in **`store.metadata`** under one key (`pg_about`) — the same
 * no-migration home as the legal documents, business hours, promo banner and
 * platform fee. The page's structure (hero → what-we-are + three feature
 * cards → foundation → founder → journey with three stages) is fixed by the
 * Figma design (`About Us Page`, node 3780:310); every piece of TEXT inside
 * that structure is editable here, plus the founder's photo.
 *
 * ⚠ THE DEFAULT TEXT IS THE REAL PAGE. Unlike the legal documents there is no
 * dual-render rule: the storefront ships the same copy below as its built-in
 * fallback, so whether an admin has saved or not, customers see the same
 * canonical page until an edit is made. `customized` exists only so the admin
 * editor can say whether the store is serving edited text. If the copy here
 * and the storefront's `src/lib/about-content.ts` drift apart, the storefront
 * only shows its own copy when the backend is unreachable — still, update
 * both together.
 *
 * ⚠ FEATURES AND STAGES ARE EXACTLY THREE. The design lays out three feature
 * cards and three journey stages (first stage rendered as "current"); the
 * admin form edits three of each and the validator refuses any other count —
 * a flexible list would silently break the layout it feeds.
 *
 * ⚠ THE WHOLE OBJECT SAVES AND FALLS BACK AS ONE. A half-valid about page is
 * worse than the default (same rule as readLegalDoc / readLevies): malformed
 * stored content is ignored WHOLE and the default serves instead.
 */

import { isAllowedMediaUrl, mediaOrigin } from "../products/product-form"

export type AboutFeature = {
  title: string
  body: string
}

export type AboutContent = {
  /** Dark hero band. `label` is the small uppercase eyebrow ("ABOUT US"). */
  hero: { label: string; title: string; body: string }
  /** "What we are" — heading + lead copy beside the three feature cards. */
  intro: { label: string; heading: string; body: string; features: AboutFeature[] }
  /** "Our foundation" — the dark card. */
  foundation: { label: string; heading: string; body: string }
  /** "The founder" — photo beside name, role and bio. `photo_url: ""` means
   *  the storefront renders its built-in founder photo. */
  founder: { label: string; name: string; role: string; bio: string; photo_url: string }
  /** "Where we're going" — copy beside the three stage pills; the FIRST stage
   *  is rendered as the current one. */
  journey: { label: string; heading: string; body: string; stages: string[] }
}

export type StoredAbout = AboutContent & {
  /** False until an admin has saved the section once. The storefront renders
   *  the same default either way — this only drives the editor's status copy. */
  customized: boolean
}

/** Key under `store.metadata`. Shared verbatim with the admin portal's
 *  `lib/site-content-shared.ts` and the storefront's `lib/about-content.ts` —
 *  change all three together or the content silently stops round-tripping. */
export const ABOUT_KEY = "pg_about"

export const ABOUT_FEATURE_COUNT = 3
export const ABOUT_STAGE_COUNT = 3

// ---------------------------------------------------------------------------
// Default content — the Figma frame's copy, verbatim. Served until an admin
// edits it, and prefills the admin editor.
// ---------------------------------------------------------------------------

export const DEFAULT_ABOUT: AboutContent = {
  hero: {
    label: "About Us",
    title: "Ghana's packaging supply chain\nhas never had real structure.",
    body:
      "Buyers, especially SMEs, have no reliable way to compare suppliers, see fair pricing, or place an order and know it will actually show up. Sourcing runs on WhatsApp threads, phone calls, and cash. It stays that way because no one has built anything better.",
  },
  intro: {
    label: "What we are",
    heading: "Ghana's first structured packaging marketplace",
    body:
      "Packaging General is Ghana's first structured marketplace for industrial and commercial packaging. We manufacture what we sell — so we hold real stock and full order visibility. No middlemen. No reselling someone else's inventory. No guessing whether it will arrive.",
    features: [
      {
        title: "We manufacture what we sell",
        body:
          "Corrugated cartons, Kraft bags, stretch wrap, woven bags, food-grade packaging — made in-house, not sourced on your behalf.",
      },
      {
        title: "Real stock, real visibility",
        body:
          "No middlemen, no reselling someone else's inventory. Full order visibility from placement to doorstep.",
      },
      {
        title: "Structured for business",
        body:
          "Fair, transparent pricing. Place an order and know it will arrive — on a timeline you can plan around.",
      },
    ],
  },
  foundation: {
    label: "Our foundation",
    heading: "Built on real manufacturing",
    body:
      "Packaging General is a venture of EON Investments & Industries, with over a decade of manufacturing experience behind it. That manufacturing base is what makes the platform possible. We're not listing products we hope to source. We're selling what we already know how to make well.",
  },
  founder: {
    label: "The founder",
    name: "Emmanuel Osei Ntim",
    role: "Founder, Packaging General",
    bio:
      "Emmanuel built Packaging General out of a simple observation: Ghana's manufacturers and retailers were losing time and money because packaging sourcing had never been given proper structure. With years of operations and supply chain work behind him, the next step was building a direct channel to buyers — one where they get certainty instead of a phone call and a maybe.",
    photo_url: "",
  },
  journey: {
    label: "Where we're going",
    heading: "Earning trust in Ghana first",
    body:
      "From there, we intend to expand across Africa, bringing the same model to manufacturers and retailers who face the same sourcing problems at a larger scale.",
    stages: ["Ghana — Now", "West Africa — Next", "Pan-Africa — Vision"],
  },
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export type FieldError = { field: string; message: string }

/** Ceilings sized for page copy, not documents — anything past them is almost
 *  certainly a paste mistake the layout would then have to swallow. */
const MAX_LABEL = 60
const MAX_HEADING = 200
const MAX_BODY = 5_000
const MAX_FEATURE_TITLE = 120
const MAX_FEATURE_BODY = 600
const MAX_STAGE = 80
const MAX_URL = 2_000

function checkText(
  errors: FieldError[],
  field: string,
  label: string,
  value: unknown,
  max: number
): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    errors.push({ field, message: `${label} cannot be empty.` })
  } else if (value.length > max) {
    errors.push({
      field,
      message: `${label} is too long (over ${max.toLocaleString()} characters).`,
    })
  }
}

/**
 * Validate a whole about-page object.
 *
 * `opts.mediaOrigin` switches on the founder-photo host rule: the WRITE path
 * passes the R2 public origin (same value the file provider serves URLs
 * from), so an admin session can only point the page at our own media domain
 * — those URLs render on the storefront. The READ path passes nothing, so
 * content stored before a media-domain move keeps serving rather than
 * invalidating the whole page.
 */
export function validateAbout(
  input: unknown,
  opts: { mediaOrigin?: string | null } = {}
): FieldError[] {
  if (!input || typeof input !== "object") {
    return [{ field: "about", message: "About content is malformed." }]
  }
  const errors: FieldError[] = []
  const about = input as Record<string, unknown>

  const section = (key: string): Record<string, unknown> | null => {
    const raw = about[key]
    if (!raw || typeof raw !== "object") {
      errors.push({ field: key, message: `The ${key} section is missing.` })
      return null
    }
    return raw as Record<string, unknown>
  }

  const hero = section("hero")
  if (hero) {
    checkText(errors, "hero.label", "The hero label", hero.label, MAX_LABEL)
    checkText(errors, "hero.title", "The hero title", hero.title, MAX_HEADING)
    checkText(errors, "hero.body", "The hero paragraph", hero.body, MAX_BODY)
  }

  const intro = section("intro")
  if (intro) {
    checkText(errors, "intro.label", "The intro label", intro.label, MAX_LABEL)
    checkText(errors, "intro.heading", "The intro heading", intro.heading, MAX_HEADING)
    checkText(errors, "intro.body", "The intro paragraph", intro.body, MAX_BODY)
    const features = intro.features
    if (!Array.isArray(features) || features.length !== ABOUT_FEATURE_COUNT) {
      errors.push({
        field: "intro.features",
        message: `The page lays out exactly ${ABOUT_FEATURE_COUNT} feature cards.`,
      })
    } else {
      features.forEach((raw, i) => {
        const n = i + 1
        if (!raw || typeof raw !== "object") {
          errors.push({
            field: `intro.features.${i}`,
            message: `Feature card ${n} is malformed.`,
          })
          return
        }
        const f = raw as Record<string, unknown>
        checkText(
          errors,
          `intro.features.${i}.title`,
          `Feature card ${n}'s title`,
          f.title,
          MAX_FEATURE_TITLE
        )
        checkText(
          errors,
          `intro.features.${i}.body`,
          `Feature card ${n}'s text`,
          f.body,
          MAX_FEATURE_BODY
        )
      })
    }
  }

  const foundation = section("foundation")
  if (foundation) {
    checkText(errors, "foundation.label", "The foundation label", foundation.label, MAX_LABEL)
    checkText(
      errors,
      "foundation.heading",
      "The foundation heading",
      foundation.heading,
      MAX_HEADING
    )
    checkText(errors, "foundation.body", "The foundation paragraph", foundation.body, MAX_BODY)
  }

  const founder = section("founder")
  if (founder) {
    checkText(errors, "founder.label", "The founder label", founder.label, MAX_LABEL)
    checkText(errors, "founder.name", "The founder's name", founder.name, MAX_HEADING)
    checkText(errors, "founder.role", "The founder's role", founder.role, MAX_HEADING)
    checkText(errors, "founder.bio", "The founder's bio", founder.bio, MAX_BODY)
    const url = founder.photo_url
    if (typeof url !== "string" || url.length > MAX_URL) {
      errors.push({
        field: "founder.photo_url",
        message: "The founder photo must be a URL (or empty for the built-in photo).",
      })
    } else if (url !== "" && opts.mediaOrigin) {
      if (!isAllowedMediaUrl(url, opts.mediaOrigin)) {
        errors.push({
          field: "founder.photo_url",
          message: `"${url}" is not a Packaging General media URL.`,
        })
      }
    }
  }

  const journey = section("journey")
  if (journey) {
    checkText(errors, "journey.label", "The journey label", journey.label, MAX_LABEL)
    checkText(errors, "journey.heading", "The journey heading", journey.heading, MAX_HEADING)
    checkText(errors, "journey.body", "The journey paragraph", journey.body, MAX_BODY)
    const stages = journey.stages
    if (!Array.isArray(stages) || stages.length !== ABOUT_STAGE_COUNT) {
      errors.push({
        field: "journey.stages",
        message: `The page lays out exactly ${ABOUT_STAGE_COUNT} journey stages.`,
      })
    } else {
      stages.forEach((stage, i) => {
        checkText(errors, `journey.stages.${i}`, `Journey stage ${i + 1}`, stage, MAX_STAGE)
      })
    }
  }

  return errors
}

/** The write path's origin rule, resolved from the same env var the file
 *  provider serves URLs from. Split out so routes stay one-liners and tests
 *  can pass an explicit origin instead. */
export function aboutMediaOrigin(): string | null {
  return mediaOrigin()
}

// ---------------------------------------------------------------------------
// Reader (metadata → typed value, malformed falls back WHOLE)
// ---------------------------------------------------------------------------

export function readAbout(
  metadata: Record<string, unknown> | null
): StoredAbout {
  const raw = metadata?.[ABOUT_KEY]
  // No origin check on read — see validateAbout's header.
  if (!raw || validateAbout(raw).length) {
    return { ...DEFAULT_ABOUT, customized: false }
  }
  const about = raw as AboutContent
  return {
    hero: { ...about.hero },
    intro: {
      label: about.intro.label,
      heading: about.intro.heading,
      body: about.intro.body,
      features: about.intro.features.map((f) => ({ title: f.title, body: f.body })),
    },
    foundation: { ...about.foundation },
    founder: { ...about.founder },
    journey: {
      label: about.journey.label,
      heading: about.journey.heading,
      body: about.journey.body,
      stages: [...about.journey.stages],
    },
    customized: true,
  }
}

/**
 * The About content to WRITE after a founder photo has been uploaded: whatever
 * is stored (an admin's edits included), with only `founder.photo_url` swapped.
 * Malformed stored content falls back WHOLE to the default text, same as the
 * reader — so the photo never lands on a page the reader would refuse anyway.
 *
 * Used by `scripts/seed-founder-photo.ts`, which moves the storefront's
 * built-in founder photo into R2 so the admin's About card shows and can
 * replace it. Kept here (not in the script) because it is the one piece of the
 * seed with a rule in it, and the one worth a unit test.
 */
export function withFounderPhoto(
  metadata: Record<string, unknown> | null,
  photoUrl: string
): AboutContent {
  const { customized: _customized, ...current } = readAbout(metadata)
  return normalizeAbout({
    ...current,
    founder: { ...current.founder, photo_url: photoUrl },
  })
}

/** The exact shape written to `store.metadata` — the input re-picked field by
 *  field so unknown keys an old or hostile client sends never persist. */
export function normalizeAbout(input: AboutContent): AboutContent {
  return {
    hero: {
      label: input.hero.label,
      title: input.hero.title,
      body: input.hero.body,
    },
    intro: {
      label: input.intro.label,
      heading: input.intro.heading,
      body: input.intro.body,
      features: input.intro.features.map((f) => ({ title: f.title, body: f.body })),
    },
    foundation: {
      label: input.foundation.label,
      heading: input.foundation.heading,
      body: input.foundation.body,
    },
    founder: {
      label: input.founder.label,
      name: input.founder.name,
      role: input.founder.role,
      bio: input.founder.bio,
      photo_url: input.founder.photo_url,
    },
    journey: {
      label: input.journey.label,
      heading: input.journey.heading,
      body: input.journey.body,
      stages: [...input.journey.stages],
    },
  }
}
