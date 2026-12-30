import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import { createFakeDb, type FakeDb } from '@/lib/triage/fake-db'

const sendCallAction = vi.hoisted(() => vi.fn())
vi.mock('@/lib/whatsapp/calling-api', () => ({ sendCallAction }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s }))
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: vi.fn() }))

import { performCallAction, type CallAction } from './actions'
import { isCallingAvailable, isCallingOn, saveCoexistenceFlag } from './eligibility'
import { displayStatus, formatDuration } from './types'
import { handleCallsWebhook, type CallsWebhookValue } from './webhook'

let db: FakeDb
const client = () => db as unknown as SupabaseClient
const calls = () => db.tables.whatsapp_calls
const sessions = () => db.tables.whatsapp_call_sessions
const config = () => db.tables.whatsapp_config[0]
const secondsAgo = (s: number) => String(Math.floor(Date.now() / 1000) - s)

type CallEvent = NonNullable<CallsWebhookValue['calls']>[number]
const event = (call: Partial<CallEvent>): CallsWebhookValue => ({
  metadata: { phone_number_id: 'pn-1' },
  contacts: [{ profile: { name: 'Asha' }, wa_id: '919800000000' }],
  calls: [
    {
      id: 'wacid.1',
      from: '919800000000',
      direction: 'USER_INITIATED',
      timestamp: secondsAgo(1),
      ...call,
    },
  ],
})
const connect = (extra: Partial<CallEvent> = {}) =>
  handleCallsWebhook(
    client(),
    event({ event: 'connect', session: { sdp_type: 'offer', sdp: 'v=0 offer' }, ...extra }),
  )
const terminate = (extra: Partial<CallEvent> = {}) =>
  handleCallsWebhook(client(), event({ event: 'terminate', status: 'COMPLETED', ...extra }))
const act = (action: CallAction, userId = 'agent-1', sdp: unknown = 'v=0 answer', accountId = 'acc-1') =>
  performCallAction(client(), {
    accountId,
    userId,
    callId: String(calls()[0].id),
    action,
    sdp,
  })

beforeEach(() => {
  sendCallAction.mockReset().mockResolvedValue(undefined)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  db = createFakeDb({
    whatsapp_config: [
      {
        account_id: 'acc-1',
        user_id: 'owner-1',
        phone_number_id: 'pn-1',
        access_token: 'token',
        is_coexistence: false,
        calling_enabled: true,
      },
    ],
    contacts: [{ id: 'contact-1', account_id: 'acc-1', name: 'Asha', phone: '919800000000' }],
    whatsapp_calls: [],
    whatsapp_call_sessions: [],
  })
  // Same guarantee as the UNIQUE constraint in migration 059.
  db.onInsert = (table, row) =>
    table === 'whatsapp_calls' && calls().some((c) => c.wa_call_id === row.wa_call_id)
      ? { code: '23505', message: 'duplicate key' }
      : null
})

describe('eligibility', () => {
  it('hides calling for coexistence and unchecked numbers', () => {
    expect(isCallingAvailable({ is_coexistence: true, calling_enabled: true })).toBe(false)
    expect(isCallingAvailable({ is_coexistence: null, calling_enabled: true })).toBe(false)
    expect(isCallingAvailable(null)).toBe(false)
    expect(isCallingAvailable({ is_coexistence: false, calling_enabled: false })).toBe(true)
    expect(isCallingOn({ is_coexistence: false, calling_enabled: false })).toBe(false)
  })

  it.each([
    [{ coexistence: true, numberChanged: false }, false],
    [{ coexistence: false, numberChanged: true }, false],
    [{ coexistence: false, numberChanged: false }, true],
  ])('saving %o leaves calling on = %s', async (args, on) => {
    await saveCoexistenceFlag(client(), { accountId: 'acc-1', ...args })
    expect(config().calling_enabled).toBe(on)
    expect(config().is_coexistence).toBe(args.coexistence)
  })
})

describe('calls webhook', () => {
  it('stores a ringing call and its offer', async () => {
    await connect()
    expect(calls()).toHaveLength(1)
    expect(calls()[0]).toMatchObject({
      status: 'ringing',
      contact_id: 'contact-1',
      caller_name: 'Asha',
    })
    expect(sessions()).toMatchObject([{ call_id: calls()[0].id, sdp_offer: 'v=0 offer' }])
  })

  it.each([{ is_coexistence: true }, { is_coexistence: null }, { calling_enabled: false }])(
    'ignores calls when the config has %o',
    async (patch) => {
      Object.assign(config(), patch)
      await connect()
      await terminate()
      expect(calls()).toHaveLength(0)
      expect(sessions()).toHaveLength(0)
    },
  )

  it('finds or creates the contact of a caller who hides the number', async () => {
    db.tables.contacts[0].wa_user_id = 'IN.1'
    await connect({ from: undefined, from_user_id: 'IN.1' })
    await connect({ id: 'wacid.2', from: undefined, from_user_id: 'IN.2' })
    expect(calls()).toMatchObject([
      { contact_id: 'contact-1', caller_phone: null },
      { contact_id: 'contacts-2', caller_phone: null },
    ])
    expect(db.tables.contacts[1]).toMatchObject({ phone: '', wa_user_id: 'IN.2', name: 'Asha' })
  })

  it('ignores a duplicate delivery', async () => {
    await connect()
    await connect()
    expect(calls()).toHaveLength(1)
    expect(sessions()).toHaveLength(1)
  })

  it('does not ring when the hang-up arrives first', async () => {
    await terminate()
    await connect()
    expect(calls()).toHaveLength(1)
    expect(calls()[0].status).toBe('missed')
    expect(sessions()).toHaveLength(0)
  })

  it('logs a late-delivered call as missed', async () => {
    await connect({ timestamp: secondsAgo(300) })
    expect(calls()[0].status).toBe('missed')
    expect(sessions()).toHaveLength(0)
  })

  it('accepts a caller with a hidden number', async () => {
    await connect({ from: undefined })
    expect(calls()[0]).toMatchObject({ contact_id: null, caller_phone: null, caller_name: 'Asha' })
  })

  it('closes an unanswered call as missed and drops the offer', async () => {
    await connect()
    await terminate()
    expect(calls()[0].status).toBe('missed')
    expect(sessions()).toHaveLength(0)
  })

  it('closes an answered call with its duration', async () => {
    await connect()
    await act('claim')
    await act('accept')
    await terminate({ start_time: secondsAgo(42), end_time: secondsAgo(0), duration: 42 })
    expect(calls()[0]).toMatchObject({ status: 'completed', duration_seconds: 42 })
  })

  it('keeps a declined call declined', async () => {
    await connect()
    await act('reject')
    await terminate()
    expect(calls()[0].status).toBe('rejected')
  })
})

describe('call actions', () => {
  beforeEach(() => connect())

  it('gives the call to one agent only', async () => {
    expect(await act('claim', 'agent-1')).toEqual({ ok: true, sdp_offer: 'v=0 offer' })
    expect(await act('claim', 'agent-2')).toMatchObject({ ok: false, status: 409 })
    expect(await act('accept', 'agent-2')).toMatchObject({ ok: false, status: 409 })
    expect(await act('end', 'agent-2')).toMatchObject({ ok: false, status: 403 })
    expect(sendCallAction).not.toHaveBeenCalled()
  })

  it('hides calls from other accounts', async () => {
    expect(await act('claim', 'agent-9', undefined, 'acc-2')).toMatchObject({ status: 404 })
  })

  it('blocks answering once the number becomes coexistence', async () => {
    config().is_coexistence = true
    expect(await act('claim')).toMatchObject({ status: 403 })
  })

  it('answers, then hangs up', async () => {
    await act('claim')
    expect(await act('pre_accept')).toEqual({ ok: true })
    expect(await act('accept')).toEqual({ ok: true })
    expect(calls()[0]).toMatchObject({ status: 'in_progress', handled_by: 'agent-1' })
    expect(sessions()).toHaveLength(0)
    expect(await act('end')).toEqual({ ok: true })
    expect(calls()[0].status).toBe('completed')
    expect(sendCallAction.mock.calls.map(([a]) => a.action)).toEqual([
      'pre_accept',
      'accept',
      'terminate',
    ])
    expect(sendCallAction.mock.calls[1][0]).toMatchObject({
      phoneNumberId: 'pn-1',
      waCallId: 'wacid.1',
      sdp: 'v=0 answer',
    })
  })

  it('lets a colleague answer after a release', async () => {
    await act('claim', 'agent-1')
    expect(await act('release', 'agent-1')).toEqual({ ok: true })
    expect(await act('claim', 'agent-2')).toMatchObject({ ok: true })
  })

  it('marks the call failed when Meta refuses the answer', async () => {
    await act('claim')
    sendCallAction.mockRejectedValueOnce(new Error('Connect timeout'))
    expect(await act('accept')).toMatchObject({ ok: false, status: 502 })
    expect(calls()[0]).toMatchObject({ status: 'failed', error: 'Connect timeout' })
  })

  it('does not reopen a call the customer ended while it was connecting', async () => {
    await act('claim')
    sendCallAction.mockImplementationOnce(() => terminate())
    expect(await act('accept')).toMatchObject({ ok: false, status: 409 })
    expect(calls()[0].status).toBe('missed')
  })

  it('rejects a malformed answer without calling Meta', async () => {
    await act('claim')
    for (const sdp of [undefined, 42, 'hello', 'v=0' + 'x'.repeat(30_000)]) {
      expect(await performCallAction(client(), {
        accountId: 'acc-1', userId: 'agent-1', callId: String(calls()[0].id), action: 'accept', sdp,
      })).toMatchObject({ status: 400 })
    }
    expect(sendCallAction).not.toHaveBeenCalled()
  })

  it('can hang up after calling is switched off', async () => {
    await act('claim')
    await act('accept')
    config().calling_enabled = false
    expect(await act('end')).toEqual({ ok: true })
  })
})

describe('display helpers', () => {
  it('shows an old ringing call as missed', () => {
    const at = (s: number) => new Date(Date.now() - s * 1000).toISOString()
    expect(displayStatus({ direction: 'inbound', status: 'ringing', started_at: at(5) })).toBe('ringing')
    expect(displayStatus({ direction: 'inbound', status: 'ringing', started_at: at(120) })).toBe('missed')
    expect(displayStatus({ direction: 'outbound', status: 'ringing', started_at: at(90) })).toBe('ringing')
    expect(displayStatus({ direction: 'outbound', status: 'dialing', started_at: at(180) })).toBe('no_answer')
  })
  it('formats durations', () => {
    expect(formatDuration(65)).toBe('1:05')
    expect(formatDuration(-3)).toBe('0:00')
  })
})
