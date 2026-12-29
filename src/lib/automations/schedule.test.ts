import { describe, expect, it } from 'vitest'
import { isWithinWorkingHours, nextRun, parseSchedule, validateWorkingHours } from './schedule'

const next = (schedule: string, tz: string, after: string) =>
  nextRun(schedule, tz, new Date(after))?.toISOString() ?? null

describe('parseSchedule', () => {
  it.each(['0 9 * * 1-5', '*/15 * * * *', '5/10 0 1,15 * 7', '09:30', '9:05'])('accepts %s', (s) => {
    expect(parseSchedule(s)).not.toBeNull()
  })
  it.each(['', '9am', '25:00', '60 * * * *', '* * * *', '*/0 * * * *', '5-1 * * * *', '* * 0 * *', 'a b c d e'])(
    'rejects "%s"',
    (s) => expect(parseSchedule(s)).toBeNull(),
  )
})

describe('nextRun', () => {
  it('reads times in the given timezone', () => {
    // 09:00 IST = 03:30 UTC
    expect(next('09:00', 'Asia/Kolkata', '2026-12-29T00:00:00Z')).toBe('2026-12-29T03:30:00.000Z')
  })

  it('is strictly after the reference time', () => {
    expect(next('09:00', 'Asia/Kolkata', '2026-12-29T03:30:00Z')).toBe('2026-12-30T03:30:00.000Z')
  })

  it('uses the local calendar day, not the UTC one', () => {
    // 20:00 UTC Sunday is already 01:30 Monday in Kolkata.
    expect(next('0 2 * * 1', 'Asia/Kolkata', '2026-12-27T20:00:00Z')).toBe('2026-12-27T20:30:00.000Z')
  })

  it('skips weekends', () => {
    expect(next('0 9 * * 1-5', 'UTC', '2027-01-01T10:00:00Z')).toBe('2027-01-04T09:00:00.000Z')
  })

  it('ORs day-of-month and weekday when both are set', () => {
    // 15th, or any Monday — Monday the 4th comes first.
    expect(next('0 0 15 * 1', 'UTC', '2027-01-01T00:00:00Z')).toBe('2027-01-04T00:00:00.000Z')
  })

  it('finds the next leap day and gives up on impossible dates', () => {
    expect(next('0 0 29 2 *', 'UTC', '2027-01-01T00:00:00Z')).toBe('2028-02-29T00:00:00.000Z')
    expect(next('0 0 31 2 *', 'UTC', '2027-01-01T00:00:00Z')).toBeNull()
  })

  it('skips a wall-clock time removed by DST', () => {
    // New York jumps 02:00 → 03:00 on 14 March 2027.
    expect(next('30 2 * * *', 'America/New_York', '2027-03-14T05:00:00Z')).toBe('2027-03-15T06:30:00.000Z')
  })

  it('runs once, at the first pass, when DST repeats a time', () => {
    // 01:30 happens twice on 7 November 2027.
    expect(next('30 1 * * *', 'America/New_York', '2027-11-07T04:00:00Z')).toBe('2027-11-07T05:30:00.000Z')
    expect(next('30 1 * * *', 'America/New_York', '2027-11-07T05:30:00Z')).toBe('2027-11-08T06:30:00.000Z')
  })

  it('returns null for an unknown timezone', () => {
    expect(next('09:00', 'Mars/Base', '2027-01-01T00:00:00Z')).toBeNull()
  })
})

describe('working hours', () => {
  const hours = { mon: [['09:00', '13:00'], ['14:00', '18:00']] as [string, string][] }
  const open = (iso: string) => isWithinWorkingHours(hours, 'Asia/Kolkata', new Date(iso))

  it('includes opening time and excludes closing time', () => {
    expect(open('2027-01-04T03:29:00Z')).toBe(false) // 08:59 IST
    expect(open('2027-01-04T03:30:00Z')).toBe(true) // 09:00
    expect(open('2027-01-04T12:30:00Z')).toBe(false) // 18:00
  })

  it('is closed in the lunch gap and on unlisted days', () => {
    expect(open('2027-01-04T08:00:00Z')).toBe(false) // 13:30
    expect(open('2027-01-05T05:00:00Z')).toBe(false) // Tuesday
  })

  it('supports open-all-day', () => {
    expect(isWithinWorkingHours({ mon: [['00:00', '24:00']] }, 'UTC', new Date('2027-01-04T23:59:00Z'))).toBe(true)
  })

  it('validates input', () => {
    expect(validateWorkingHours(hours)).toBeNull()
    expect(validateWorkingHours({})).toBeNull()
    expect(validateWorkingHours(null)).toMatch(/per day/)
    expect(validateWorkingHours({ funday: [] })).toMatch(/Unknown day/)
    expect(validateWorkingHours({ mon: [['9', '18:00']] })).toMatch(/valid times/)
    expect(validateWorkingHours({ mon: [['18:00', '09:00']] })).toMatch(/after opening/)
    expect(validateWorkingHours({ mon: [['09:00', '13:00'], ['12:00', '18:00']] })).toMatch(/overlap/)
  })
})
