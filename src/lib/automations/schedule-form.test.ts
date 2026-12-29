import { describe, expect, it } from 'vitest'
import { fromScheduleForm, toScheduleForm } from './schedule-form'

describe('schedule form', () => {
  it.each([
    ['0 9 * * *', { mode: 'daily', time: '09:00' }],
    ['30 18 * * 1,3,5', { mode: 'weekly', time: '18:30', days: [1, 3, 5] }],
    ['5 0 31 * *', { mode: 'monthly', time: '00:05', day: 31 }],
    ['*/15 9-17 * * 1-5', { mode: 'custom', cron: '*/15 9-17 * * 1-5' }],
    ['0 9 1 * 1', { mode: 'custom', cron: '0 9 1 * 1' }],
    ['0 9 1 6 *', { mode: 'custom', cron: '0 9 1 6 *' }],
    ['nonsense', { mode: 'custom', cron: 'nonsense' }],
  ])('round-trips %s', (cron, form) => {
    expect(toScheduleForm(cron)).toEqual(form)
    expect(fromScheduleForm(toScheduleForm(cron))).toBe(cron)
  })
  it('reads the short HH:mm form and weekday ranges', () => {
    expect(toScheduleForm('7:05')).toEqual({ mode: 'daily', time: '07:05' })
    expect(toScheduleForm('0 9 * * 1-5')).toMatchObject({ mode: 'weekly', days: [1, 2, 3, 4, 5] })
  })
  it('is empty when the time or the days are missing', () => {
    expect(fromScheduleForm({ mode: 'daily', time: '' })).toBe('')
    expect(fromScheduleForm({ mode: 'weekly', time: '09:00', days: [] })).toBe('')
  })
})
