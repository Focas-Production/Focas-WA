import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  db: null as unknown as ReturnType<typeof import('@/lib/test/memory-db').memoryDb>,
  batches: [] as unknown[][],
  added: 1,
  run: vi.fn(),
}))
vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (t: string) => h.db.client.from(t),
    rpc: async (name: string) =>
      name === 'claim_due_sequence_steps'
        ? { data: h.batches.shift() ?? [], error: null }
        : { data: h.added, error: null },
  }),
}))
vi.mock('@/lib/automations/engine', () => ({ runSingleAction: h.run }))
vi.mock('@/lib/whatsapp/resolve-conversation', () => ({
  findOrCreateConversationRow: vi.fn(async () => 'conv'),
}))

import { memoryDb } from '@/lib/test/memory-db'
import { processDueSequenceSteps, startSequence, stopEnrollments } from './engine'
import { beyondReplyWindow, parseSequence, stepProblem } from './validate'

const step = (over = {}) => ({
  enrollment_id: 'e1', account_id: 'A', sequence_id: 's', user_id: 'u', contact_id: 'c1',
  conversation_id: null, step_id: 'st', step_type: 'send_template',
  step_config: { template_name: 'x' }, ...over,
})
const wrote = (hoursAgo: number) =>
  h.db.tables.messages.push({
    conversation_id: 'conv', sender_type: 'customer',
    created_at: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
  })
const log = () => h.db.tables.sequence_sends[0]

beforeEach(() => {
  h.db = memoryDb()
  Object.assign(h.db.tables, {
    contacts: [{ id: 'c1', account_id: 'A', allow_campaign: true }],
    messages: [],
    sequence_sends: [],
    sequence_enrollments: [
      { id: 'e1', account_id: 'A', sequence_id: 's', contact_id: 'c1', status: 'active' },
      { id: 'e2', account_id: 'A', sequence_id: 's2', contact_id: 'c1', status: 'active' },
      { id: 'e3', account_id: 'B', sequence_id: 's3', contact_id: 'c1', status: 'active' },
    ],
    sequences: [
      { id: 's', account_id: 'A', name: 'Drip', is_active: true },
      { id: 'off', account_id: 'A', name: 'Off', is_active: false },
      { id: 'foreign', account_id: 'B', name: 'B', is_active: true },
    ],
  })
  h.batches = []
  h.added = 1
  h.run.mockReset().mockResolvedValue('sent')
})

describe('processDueSequenceSteps', () => {
  it('sends a template to someone who never wrote', async () => {
    h.batches = [[step()]]
    expect(await processDueSequenceSteps()).toBe(1)
    expect(h.run).toHaveBeenCalledWith(
      expect.objectContaining({ stepType: 'send_template', conversationId: 'conv', contactId: 'c1' }),
    )
    expect(log()).toMatchObject({ status: 'sent', step_id: 'st' })
  })
  it.each([[23, 'sent', 1], [25, 'skipped', 0]])(
    'free text %i hours after their last message: %s',
    async (hours, status, sent) => {
      wrote(hours)
      h.batches = [[step({ step_type: 'send_message', step_config: { text: 'hi' } })]]
      expect(await processDueSequenceSteps()).toBe(sent)
      expect(log().status).toBe(status)
    },
  )
  it('stops someone who opted out meanwhile', async () => {
    h.db.tables.contacts[0].allow_campaign = false
    h.batches = [[step()]]
    expect(await processDueSequenceSteps()).toBe(0)
    expect(h.run).not.toHaveBeenCalled()
    expect(h.db.tables.sequence_enrollments[0]).toMatchObject({ status: 'stopped', end_reason: 'opted_out' })
  })
  it('one failure is logged and holds nobody else up', async () => {
    h.db.tables.contacts.push({ id: 'c2', account_id: 'A', allow_campaign: true })
    h.run.mockRejectedValueOnce(new Error('wallet is empty'))
    h.batches = [[step(), step({ enrollment_id: 'e9', contact_id: 'c2' })], [], [step()]]
    expect(await processDueSequenceSteps()).toBe(2)
    expect(log()).toMatchObject({ status: 'failed', detail: 'wallet is empty' })
    // Moving on is the claim's job; a failed message keeps them in.
    expect(h.db.tables.sequence_enrollments[0].status).toBe('active')
  })
})

describe('starting and stopping', () => {
  const start = (sequenceId: string) =>
    startSequence({ accountId: 'A', sequenceId, contactId: 'c1', conversationId: null })
  it('starts, and says so when nothing was added', async () => {
    expect(await start('s')).toContain('added to "Drip"')
    h.added = 0
    expect(await start('s')).toContain('not added')
  })
  it("refuses one that is off, or another account's", async () => {
    await expect(start('off')).rejects.toThrow('switched off')
    await expect(start('foreign')).rejects.toThrow('no longer exists')
  })
  it('stops one or every sequence of the contact, in this account only', async () => {
    const args = { accountId: 'A', contactId: 'c1', reason: 'rule' as const }
    expect(await stopEnrollments({ ...args, sequenceId: 's' })).toBe(1)
    expect(await stopEnrollments(args)).toBe(1)
    expect(h.db.tables.sequence_enrollments.map((e) => e.status)).toEqual(['stopped', 'stopped', 'active'])
  })
  it('never stops everyone by accident', async () => {
    await expect(stopEnrollments({ accountId: 'A', reason: 'manual' })).rejects.toThrow()
  })
})

describe('parseSequence', () => {
  const text = (over = {}) => ({ delay_minutes: 0, step_type: 'send_message', step_config: { text: 'hi' }, ...over })
  const base = { name: ' Drip ', is_active: true, steps: [text()] }
  it('normalises', () => {
    expect(parseSequence({ ...base, send_from: '09:00:00', send_to: '20:00', timezone: 'Asia/Kolkata' })).toEqual({
      ok: true,
      value: {
        name: 'Drip', is_active: true, stop_on_reply: true,
        send_from: '09:00', send_to: '20:00', timezone: 'Asia/Kolkata', steps: [text()],
      },
    })
  })
  it('lets a draft be incomplete', () => {
    expect(parseSequence({ ...base, is_active: false, steps: [] }).ok).toBe(true)
    expect(parseSequence({ ...base, is_active: false, steps: [text({ step_config: {} })] }).ok).toBe(true)
  })
  it.each([
    [null],
    [{ ...base, name: ' ' }],
    [{ ...base, name: 'x'.repeat(121) }],
    [{ ...base, steps: [] }],
    [{ ...base, steps: 'x' }],
    [{ ...base, steps: [text({ step_config: { text: ' ' } })] }],
    [{ ...base, steps: [text({ step_type: 'send_webhook' })] }],
    [{ ...base, steps: [text({ delay_minutes: -1 })] }],
    [{ ...base, steps: [text({ delay_minutes: 1.5 })] }],
    [{ ...base, steps: [text({ delay_minutes: null })] }],
    [{ ...base, steps: [text({ delay_minutes: 525601 })] }],
    [{ ...base, steps: [text({ id: 'a' }), text({ id: 'a' })] }],
    [{ ...base, steps: Array(51).fill(text()) }],
    [{ ...base, send_from: '09:00' }],
    [{ ...base, send_from: '09:00', send_to: '09:00', timezone: 'UTC' }],
    [{ ...base, send_from: '25:00', send_to: '09:00', timezone: 'UTC' }],
    [{ ...base, send_from: '08:00', send_to: '09:00', timezone: 'Mars/Base' }],
  ])('refuses %j', (body) => expect(parseSequence(body).ok).toBe(false))
  it('names the empty template value', () => {
    expect(
      stepProblem({ step_type: 'send_template', step_config: { template_name: 'x', variables: { a: 'b', name: ' ' } } }),
    ).toContain('{{name}}')
  })
  it('warns about free text a day or more after joining', () => {
    const s = (delay_minutes: number, step_type: 'send_message' | 'send_template' = 'send_message') => ({ delay_minutes, step_type })
    expect(beyondReplyWindow([s(0), s(720), s(720), s(5, 'send_template')])).toEqual([false, false, true, false])
  })
})
