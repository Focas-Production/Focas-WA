import { parseSchedule } from './schedule'

// The schedule picker's view of a stored cron expression. Anything the
// picker cannot show stays editable as "custom".

export type ScheduleForm =
  | { mode: 'daily'; time: string }
  | { mode: 'weekly'; time: string; days: number[] }
  | { mode: 'monthly'; time: string; day: number }
  | { mode: 'custom'; cron: string }

const pad = (n: number) => String(n).padStart(2, '0')

export function toScheduleForm(schedule: string): ScheduleForm {
  if (!schedule.trim()) return { mode: 'daily', time: '09:00' }
  const p = parseSchedule(schedule)
  const fields = schedule.trim().split(/\s+/)
  const everyMonth = p?.months.size === 12
  if (!p || p.hours.length !== 1 || p.minutes.length !== 1 || !everyMonth || p.eitherDay) {
    return { mode: 'custom', cron: schedule }
  }
  const time = `${pad(p.hours[0])}:${pad(p.minutes[0])}`
  const allDays = p.days.size === 31
  const allWeekdays = p.weekdays.size === 7
  if (allDays && allWeekdays) return { mode: 'daily', time }
  if (allDays) return { mode: 'weekly', time, days: [...p.weekdays].sort() }
  if (allWeekdays && p.days.size === 1 && /^\d+$/.test(fields[2] ?? '')) {
    return { mode: 'monthly', time, day: [...p.days][0] }
  }
  return { mode: 'custom', cron: schedule }
}

/** '' when the form is incomplete, so validation asks for a schedule. */
export function fromScheduleForm(form: ScheduleForm): string {
  if (form.mode === 'custom') return form.cron.trim()
  const m = /^(\d{2}):(\d{2})/.exec(form.time)
  if (!m) return ''
  const at = `${Number(m[2])} ${Number(m[1])}`
  if (form.mode === 'daily') return `${at} * * *`
  if (form.mode === 'monthly') return `${at} ${form.day} * *`
  return form.days.length ? `${at} * * ${[...form.days].sort().join(',')}` : ''
}
