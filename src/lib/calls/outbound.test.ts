import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import { createFakeDb, type FakeDb } from '@/lib/triage/fake-db'

const api = vi.hoisted(() => ({
  connectCall: vi.fn(),
  sendCallAction: vi.fn(),
  getCallPermission: vi.fn(),
  getPermissionTemplate: vi.fn(),
  sendCallPermissionRequest: vi.fn(),
  sendPermissionTemplate: vi.fn(),
}))
const wallet = vi.hoisted(() => ({
  chargeTemplateSend: vi.fn(),
  refundTemplateCharge: vi.fn(),
  stampChargeReference: vi.fn(),
}))
vi.mock('@/lib/whatsapp/calling-api', async (original) => ({
  ...(await original<typeof import('@/lib/whatsapp/calling-api')>()),
  ...api,
}))
vi.mock('@/lib/wallet/wallet', () => ({
  ...wallet,
  WalletError: class WalletError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message)
    }
  },
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s }))
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: vi.fn() }))

import { WalletError } from '@/lib/wallet/wallet'
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import { performCallAction, type CallAction } from './actions'
import { placeCall } from './outbound'
import {
  describePermissionReply,
  getCallPermissionState,
  requestCallPermission,
} from './permission'
import { handleCallsWebhook } from './webhook'

let db: FakeDb
const client = () => db as unknown as SupabaseClient
const row = () => db.tables.whatsapp_calls[0]
const config = () => db.tables.whatsapp_config[0]
const now = () => String(Math.floor(Date.now() / 1000))
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()

const place = () =>
  placeCall(client(), {
    accountId: 'acc-1',
    userId: 'agent-1',
    contactId: 'contact-1',
    sdp: 'v=0 offer',
  })
const act = (action: CallAction, userId = 'agent-1') =>
  performCallAction(client(), { accountId: 'acc-1', userId, callId: String(row().id), action })
const status = (value: string, extra = {}) =>
  handleCallsWebhook(client(), {
    metadata: { phone_number_id: 'pn-1' },
    statuses: [{ id: 'wacid.out', type: 'call', status: value, timestamp: now(), ...extra }],
  })
const callEvent = (event: string, extra = {}) =>
  handleCallsWebhook(client(), {
    metadata: { phone_number_id: 'pn-1' },
    calls: [
      { id: 'wacid.out', event, direction: 'BUSINESS_INITIATED', timestamp: now(), ...extra },
    ],
  })
const connected = (extra = {}) =>
  callEvent('connect', { session: { sdp_type: 'answer', sdp: 'v=0 answer' }, ...extra })
const ended = (extra = {}) => callEvent('terminate', { status: 'COMPLETED', ...extra })

beforeEach(() => {
  Object.values({ ...api, ...wallet }).forEach((fn) => fn.mockReset())
  api.connectCall.mockResolvedValue('wacid.out')
  api.sendCallAction.mockResolvedValue(undefined)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  db = createFakeDb({
    whatsapp_config: [
      {
        account_id: 'acc-1',
        user_id: 'owner-1',
        phone_number_id: 'pn-1',
        waba_id: 'waba-1',
        access_token: 'token',
        is_coexistence: false,
        calling_enabled: true,
      },
    ],
    contacts: [{ id: 'contact-1', account_id: 'acc-1', name: 'Asha', phone: '+91 98000 00000' }],
    whatsapp_calls: [],
    whatsapp_call_sessions: [],
    conversations: [
      { id: 'conv-1', account_id: 'acc-1', contact_id: 'contact-1', channel: 'whatsapp' },
    ],
    messages: [],
  })
})
afterEach(() => vi.useRealTimers())

describe('placing a call', () => {
  it('rings, connects, and completes', async () => {
    const { id } = await place()
    expect(api.connectCall).toHaveBeenCalledWith({
      phoneNumberId: 'pn-1',
      accessToken: 'token',
      to: '919800000000',
      offerSdp: 'v=0 offer',
      reference: id,
    })
    expect(row()).toMatchObject({ status: 'dialing', wa_call_id: 'wacid.out', caller_name: 'Asha' })
    expect(await act('get_answer')).toMatchObject({ ok: false, status: 409 })

    await connected()
    expect(row().answer_ready).toBe(true)
    expect(await act('get_answer', 'agent-2')).toMatchObject({ status: 403 })
    expect(await act('get_answer')).toEqual({ ok: true, sdp_answer: 'v=0 answer' })

    await status('RINGING')
    expect(row().status).toBe('ringing')
    await status('ACCEPTED')
    expect(row().status).toBe('in_progress')
    await status('RINGING') // late
    expect(row().status).toBe('in_progress')

    await ended({ start_time: now(), end_time: now(), duration: 30 })
    expect(row()).toMatchObject({ status: 'completed', duration_seconds: 30 })
    expect(db.tables.whatsapp_call_sessions).toHaveLength(0)
  })

  it('finds the call when webhooks beat the Meta response', async () => {
    api.connectCall.mockImplementation(async ({ reference }) => {
      await connected({ biz_opaque_callback_data: reference })
      await status('RINGING', { biz_opaque_callback_data: reference })
      return 'wacid.out'
    })
    await place()
    expect(row()).toMatchObject({ status: 'ringing', answer_ready: true, wa_call_id: 'wacid.out' })
  })

  it('waits for the call id when a webhook has no reference', async () => {
    vi.useFakeTimers()
    const early = connected()
    await vi.advanceTimersByTimeAsync(300)
    await place()
    await vi.advanceTimersByTimeAsync(3000)
    await early
    expect(row().answer_ready).toBe(true)
  })

  it.each([
    [{ is_coexistence: true }, 403],
    [{ is_coexistence: null }, 403],
    [{ calling_enabled: false }, 403],
  ])('is refused when the config has %o', async (patch, code) => {
    Object.assign(config(), patch)
    await expect(place()).rejects.toMatchObject({ status: code })
    expect(api.connectCall).not.toHaveBeenCalled()
    expect(db.tables.whatsapp_calls).toHaveLength(0)
  })

  it('cannot call a contact of another account', async () => {
    db.tables.contacts[0].account_id = 'acc-2'
    await expect(place()).rejects.toMatchObject({ status: 404 })
  })

  it('explains a Meta refusal and logs the call as failed', async () => {
    api.connectCall.mockRejectedValue(new MetaApiError('raw', 401, 138006))
    await expect(place()).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining('has not allowed calls'),
    })
    expect(row().status).toBe('failed')
  })
})

describe('how outgoing calls end', () => {
  it('no answer', async () => {
    await place()
    await status('RINGING')
    await ended()
    expect(row().status).toBe('no_answer')
  })

  it.each([
    ['before', async () => (await status('REJECTED'), await ended())],
    ['after', async () => (await ended(), await status('REJECTED'))],
  ])('declined, with the decline arriving %s the hang-up', async (_, run) => {
    await place()
    await run()
    expect(row().status).toBe('rejected')
  })

  it('cancelled by the agent while ringing', async () => {
    await place()
    await status('RINGING')
    expect(await act('end')).toEqual({ ok: true })
    expect(api.sendCallAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'terminate', waCallId: 'wacid.out' }),
    )
    await ended()
    expect(row().status).toBe('cancelled')
  })

  it('cancelled before Meta answered: the call is stopped on Meta', async () => {
    api.connectCall.mockImplementation(async () => {
      await act('end')
      return 'wacid.out'
    })
    await expect(place()).rejects.toMatchObject({ status: 409 })
    expect(row().status).toBe('cancelled')
    expect(api.sendCallAction.mock.calls.map(([a]) => a.action)).toEqual(['terminate'])
  })

  it('stops a call that connects after our request timed out', async () => {
    api.connectCall.mockRejectedValue(new Error('timeout'))
    await expect(place()).rejects.toMatchObject({ status: 502 })
    await connected({ biz_opaque_callback_data: row().id })
    expect(api.sendCallAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'terminate', waCallId: 'wacid.out' }),
    )
    expect(row().status).toBe('failed')
  })

  it('only the calling agent can hang up, and incoming actions do not apply', async () => {
    await place()
    await status('RINGING')
    expect(await act('end', 'agent-2')).toMatchObject({ status: 403 })
    for (const action of ['claim', 'reject', 'release'] as const) {
      expect(await act(action)).toMatchObject({ status: 400 })
    }
    expect(row().status).toBe('ringing')
  })
})

describe('call permission', () => {
  const args = { accountId: 'acc-1', contactId: 'contact-1' }
  const ask = (body: unknown = 'May we call?') =>
    requestCallPermission(client(), { ...args, userId: 'agent-1', body })
  const customerWrote = (h: number) =>
    db.tables.messages.push({
      id: 'm1',
      conversation_id: 'conv-1',
      sender_type: 'customer',
      created_at: hoursAgo(h),
    })

  beforeEach(() => {
    api.getCallPermission.mockResolvedValue({
      status: 'no_permission',
      expiresAt: null,
      canCall: false,
      canRequest: true,
    })
    api.sendCallPermissionRequest.mockResolvedValue('wamid.1')
    api.sendPermissionTemplate.mockResolvedValue('wamid.2')
    api.getPermissionTemplate.mockResolvedValue({ status: 'APPROVED', category: 'utility' })
  })

  it.each([
    ['message', 2, 'APPROVED'],
    ['template', 30, 'APPROVED'],
    ['unavailable', 30, 'PENDING'],
  ])('asks via %s when the last message is %i h old and the template is %s', async (via, h, st) => {
    customerWrote(h)
    api.getPermissionTemplate.mockResolvedValue({ status: st, category: 'utility' })
    expect((await getCallPermissionState(client(), args)).requestVia).toBe(via)
  })

  it('a recent incoming call also opens the window', async () => {
    db.tables.whatsapp_calls.push({
      account_id: 'acc-1',
      contact_id: 'contact-1',
      direction: 'inbound',
      started_at: hoursAgo(1),
    })
    expect((await getCallPermissionState(client(), args)).requestVia).toBe('message')
  })

  it('sends a free message in the window and shows it in the chat', async () => {
    customerWrote(1)
    await ask()
    expect(wallet.chargeTemplateSend).not.toHaveBeenCalled()
    expect(db.tables.messages.at(-1)).toMatchObject({
      message_id: 'wamid.1',
      sender_type: 'agent',
      content_text: '📞 May we call?',
    })
    await expect(ask('  ')).rejects.toMatchObject({ status: 400 })
  })

  it('charges the wallet for the template', async () => {
    await ask()
    expect(wallet.chargeTemplateSend).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'utility', accountId: 'acc-1' }),
    )
    const { reference } = wallet.chargeTemplateSend.mock.calls[0][0]
    expect(wallet.stampChargeReference).toHaveBeenCalledWith(reference, 'wamid.2')
    expect(db.tables.messages.at(-1)).toMatchObject({ content_type: 'template' })
  })

  it('refunds when Meta refuses the template', async () => {
    api.sendPermissionTemplate.mockRejectedValue(new MetaApiError('raw', 400, 138009))
    await expect(ask()).rejects.toMatchObject({ status: 502 })
    expect(wallet.refundTemplateCharge).toHaveBeenCalledTimes(1)
    expect(db.tables.messages).toHaveLength(0)
  })

  it('does not send without wallet balance or an approved template', async () => {
    wallet.chargeTemplateSend.mockRejectedValue(new WalletError('insufficient_balance', 'Top up'))
    await expect(ask()).rejects.toMatchObject({ status: 402 })
    api.getPermissionTemplate.mockResolvedValue(null)
    await expect(ask()).rejects.toMatchObject({ status: 409 })
    expect(api.sendPermissionTemplate).not.toHaveBeenCalled()
  })

  it('describes the customer reply', () => {
    const at = 1_800_000_000
    const week = at + 7 * 86_400
    expect(describePermissionReply({ response: 'accept', expiration_timestamp: String(week) }, at)).toContain('7 days')
    expect(describePermissionReply({ response: 'accept', is_permanent: true }, at)).toBe('📞 Allowed WhatsApp calls')
    expect(describePermissionReply({ response: 'reject' }, at)).toContain('Did not allow')
    expect(describePermissionReply({ response: 'reject', response_source: 'automatic' }, at)).toContain('unanswered')
  })
})
