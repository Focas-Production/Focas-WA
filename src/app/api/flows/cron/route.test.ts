import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  db: null as unknown as ReturnType<typeof import('@/lib/test/memory-db').memoryDb>,
  send: vi.fn(),
  wake: vi.fn(),
}))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => h.db.client }))
vi.mock('@/lib/flows/engine', () => ({ wakeDueRuns: h.wake }))
vi.mock('@/lib/flows/meta-send', () => ({ engineSendText: h.send }))

import { memoryDb } from '@/lib/test/memory-db'
import { GET } from './route'

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const run = (id: string, minutes: number, policy: object = {}, extra: object = {}) =>
  h.db.tables.flow_runs.push({
    id, account_id: 'a', user_id: 'u', contact_id: id, conversation_id: 'v', status: 'active',
    wake_at: null, last_advanced_at: ago(minutes), flows: { fallback_policy: policy }, ...extra,
  })
const status = (id: string) => h.db.tables.flow_runs.find((r) => r.id === id)?.status
const call = (secret = 's') =>
  GET(new Request('http://x', { headers: { 'x-cron-secret': secret } }))

beforeEach(() => {
  process.env.AUTOMATION_CRON_SECRET = 's'
  h.db = memoryDb()
  h.db.tables.flow_runs = []
  h.send.mockReset().mockResolvedValue({})
  h.wake.mockReset().mockResolvedValue(2)
})

describe('chatbot timer', () => {
  it('ends only runs past their own limit, and says so', async () => {
    run('1', 20, { on_timeout_hours: 0.25, timeout_message: 'Bye' })
    run('2', 10, { on_timeout_hours: 0.25, timeout_message: 'Bye' })
    run('3', 23 * 60)
    expect(await (await call()).json()).toEqual({ swept: 1, woken: 2 })
    expect([status('1'), status('2'), status('3')]).toEqual(['timed_out', 'active', 'active'])
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.send).toHaveBeenCalledWith(expect.objectContaining({ contactId: '1', text: 'Bye' }))
  })
  it('leaves runs waiting on a delay alone', async () => {
    run('1', 5000, {}, { wake_at: new Date(Date.now() + 1000).toISOString() })
    expect((await (await call()).json()).swept).toBe(0)
  })
  it('sends nothing once WhatsApp would refuse it', async () => {
    run('1', 25 * 60, { on_timeout_hours: 24, timeout_message: 'Bye' })
    await call()
    expect(status('1')).toBe('timed_out')
    expect(h.send).not.toHaveBeenCalled()
  })
  it('records a refused message and carries on', async () => {
    h.send.mockRejectedValueOnce(new Error('blocked'))
    run('1', 60, { on_timeout_hours: 0.5, timeout_message: 'Bye' })
    run('2', 60, { on_timeout_hours: 0.5, timeout_message: 'Bye' })
    expect((await (await call()).json()).swept).toBe(2)
    expect(h.db.tables.flow_run_events[0].payload).toMatchObject({ reason: 'blocked' })
  })
  it('handles more runs than fit in one page', async () => {
    for (let i = 0; i < 1203; i++) run(`r${String(i).padStart(5, '0')}`, 5000)
    expect((await (await call()).json()).swept).toBe(1203)
  })
  it('refuses callers without the secret', async () => {
    expect((await call('nope')).status).toBe(401)
    expect(h.wake).not.toHaveBeenCalled()
  })
})
