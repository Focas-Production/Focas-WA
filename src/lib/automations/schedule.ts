// ------------------------------------------------------------
// Schedules for `time_based` rules, plus account working hours. Both
// are read in a named timezone, so DST is handled here in one place.
// ------------------------------------------------------------

export interface ParsedSchedule {
  minutes: number[]
  hours: number[]
  days: Set<number>
  months: Set<number>
  weekdays: Set<number>
  /** Cron quirk: with BOTH day fields restricted, either one may match. */
  eitherDay: boolean
}

/** Accepts "HH:mm" (daily) or a five-field cron expression. */
export function parseSchedule(input: string): ParsedSchedule | null {
  const s = input.trim()
  const daily = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s)
  if (daily) return parseSchedule(`${Number(daily[2])} ${Number(daily[1])} * * *`)

  const fields = s.split(/\s+/)
  if (fields.length !== 5) return null
  const minutes = parseField(fields[0], 0, 59)
  const hours = parseField(fields[1], 0, 23)
  const days = parseField(fields[2], 1, 31)
  const months = parseField(fields[3], 1, 12)
  const weekdays = parseField(fields[4], 0, 7)
  if (!minutes || !hours || !days || !months || !weekdays) return null

  return {
    minutes,
    hours,
    days: new Set(days),
    months: new Set(months),
    weekdays: new Set(weekdays.map((d) => d % 7)), // 7 is also Sunday
    eitherDay: !fields[2].startsWith('*') && !fields[4].startsWith('*'),
  }
}

function parseField(field: string, min: number, max: number): number[] | null {
  const out = new Set<number>()
  for (const part of field.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part)
    if (!m) return null
    const step = m[2] === undefined ? 1 : Number(m[2])
    if (step < 1) return null
    let from = min
    let to = max
    if (m[1] !== '*') {
      const [a, b] = m[1].split('-').map(Number)
      from = a
      // "5/10" means "from 5 onwards, every 10".
      to = b ?? (m[2] === undefined ? a : max)
    }
    if (from < min || to > max || from > to) return null
    for (let v = from; v <= to; v += step) out.add(v)
  }
  return [...out].sort((a, b) => a - b)
}

/** Far enough ahead to reach the next 29 February. */
const SEARCH_DAYS = 366 * 8

/** First run strictly after `after`, or null when it can never run
 *  (e.g. 31 February) or the input is invalid. */
export function nextRun(schedule: string, timeZone: string, after: Date): Date | null {
  const parsed = parseSchedule(schedule)
  if (!parsed) return null
  const start = zonedParts(after, timeZone)
  if (!start) return null

  for (let i = 0; i <= SEARCH_DAYS; i++) {
    const day = new Date(Date.UTC(start.year, start.month - 1, start.day + i))
    if (!parsed.months.has(day.getUTCMonth() + 1)) continue
    const dom = parsed.days.has(day.getUTCDate())
    const dow = parsed.weekdays.has(day.getUTCDay())
    if (parsed.eitherDay ? !(dom || dow) : !(dom && dow)) continue

    for (const hour of parsed.hours) {
      for (const minute of parsed.minutes) {
        const at = zonedToUtc(
          Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute),
          timeZone,
        )
        // null: this wall-clock time is skipped by a DST change today.
        if (at && at.getTime() > after.getTime()) return at
      }
    }
  }
  return null
}

interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function zonedParts(date: Date, timeZone: string): ZonedParts | null {
  let fmt = formatters.get(timeZone)
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
      })
    } catch {
      return null
    }
    formatters.set(timeZone, fmt)
  }
  const p: Record<string, number> = {}
  for (const { type, value } of fmt.formatToParts(date)) p[type] = Number(value)
  return { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute }
}

/** The zone's wall clock at `ms`, encoded as if it were UTC. */
function wallClock(ms: number, timeZone: string): number {
  const p = zonedParts(new Date(ms), timeZone)!
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
}

function zonedToUtc(wall: number, timeZone: string): Date | null {
  // Try the offsets in force either side of the target; the earlier
  // instant wins when the time happens twice.
  const candidates = [wall - 86_400_000, wall + 86_400_000]
    .map((probe) => wall - (wallClock(probe, timeZone) - probe))
    .filter((ms) => wallClock(ms, timeZone) === wall)
  return candidates.length ? new Date(Math.min(...candidates)) : null
}

// ------------------------------------------------------------
// Working hours
// ------------------------------------------------------------

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
export type Weekday = (typeof WEEKDAYS)[number]
/** Open ranges per day, "HH:mm" 24h. A missing or empty day is closed. */
export type WorkingHours = Partial<Record<Weekday, [string, string][]>>

/** Minutes since midnight; "24:00" is allowed as an end of day. */
function toMinutes(s: unknown): number | null {
  if (s === '24:00') return 1440
  const m = typeof s === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s) : null
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

export function validateWorkingHours(input: unknown): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return 'Working hours must be set per day.'
  }
  for (const [day, ranges] of Object.entries(input)) {
    if (!(WEEKDAYS as readonly string[]).includes(day)) return `Unknown day "${day}".`
    if (!Array.isArray(ranges)) return `Hours for ${day} must be a list.`
    const spans: [number, number][] = []
    for (const range of ranges) {
      const from = Array.isArray(range) ? toMinutes(range[0]) : null
      const to = Array.isArray(range) ? toMinutes(range[1]) : null
      if (from === null || to === null) return `Enter valid times for ${day}.`
      // An overnight shift needs one range on each day, so that "closed
      // on Sunday" always means closed on Sunday.
      if (from >= to) return `Closing time must be after opening time on ${day}.`
      spans.push([from, to])
    }
    spans.sort((a, b) => a[0] - b[0])
    if (spans.some((s, i) => i > 0 && s[0] < spans[i - 1][1])) {
      return `Hours overlap on ${day}.`
    }
  }
  return null
}

/** Opening minute is included, closing minute is not. */
export function isWithinWorkingHours(
  hours: WorkingHours,
  timeZone: string,
  at: Date = new Date(),
): boolean {
  const p = zonedParts(at, timeZone)
  if (!p) return false
  const weekday = WEEKDAYS[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()]
  const now = p.hour * 60 + p.minute
  return (hours[weekday] ?? []).some(([a, b]) => {
    const from = toMinutes(a)
    const to = toMinutes(b)
    return from !== null && to !== null && now >= from && now < to
  })
}
