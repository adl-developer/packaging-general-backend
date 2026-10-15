import {
  DAY_KEYS,
  type BusinessHours,
  type DayKey,
} from "../api/admin/pg/settings/site-content"

/**
 * Settings → Business Hours condensed into display lines: consecutive days
 * with identical hours are grouped ("Mon - Fri: 8:00 AM - 5:00 PM (GMT)") and
 * closed days are left out.
 *
 * Twin of the storefront footer's `getFooterHoursLines`
 * (`storefront/src/lib/site-content.ts`) — same grouping, same wording, so the
 * emails and the website never disagree. Nothing checks the two against each
 * other; change both together.
 */

const DAY_ABBREV: Record<DayKey, string> = {
  monday: "Mon",
  tuesday: "Tue",
  wednesday: "Wed",
  thursday: "Thu",
  friday: "Fri",
  saturday: "Sat",
  sunday: "Sun",
}

/** "08:00" → "8:00 AM". Falls back to the raw string on anything odd. */
export function formatTime12h(hhmm: string): string {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm)
  if (!match) return hhmm
  const hour = Number(match[1])
  const suffix = hour < 12 ? "AM" : "PM"
  const hour12 = hour % 12 === 0 ? 12 : hour % 12
  return `${hour12}:${match[2]} ${suffix}`
}

export function businessHoursLines(hours: BusinessHours): string[] {
  const lines: string[] = []
  let run: { start: DayKey; end: DayKey; from: string; to: string } | null =
    null
  const flush = () => {
    if (!run) return
    const days =
      run.start === run.end
        ? DAY_ABBREV[run.start]
        : `${DAY_ABBREV[run.start]} - ${DAY_ABBREV[run.end]}`
    lines.push(
      `${days}: ${formatTime12h(run.from)} - ${formatTime12h(run.to)} (GMT)`
    )
    run = null
  }

  for (const day of DAY_KEYS) {
    const d = hours[day]
    if (!d?.open) {
      flush()
      continue
    }
    if (run && run.from === d.from && run.to === d.to) {
      run.end = day
    } else {
      flush()
      run = { start: day, end: day, from: d.from, to: d.to }
    }
  }
  flush()
  return lines
}
