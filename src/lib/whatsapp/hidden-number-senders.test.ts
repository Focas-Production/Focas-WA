// Rules, chatbots and campaigns sending to a customer who hides their number.
// Only `fetch` is faked, so these check the request WhatsApp really gets.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createFakeDb, type FakeDb } from '@/lib/triage/fake-db'

const h = vi.hoisted(() => ({
  db: null as unknown,
  charge: vi.fn(async () => {}),
  refund: vi.fn(async () => {}),
  event: vi.fn(async () => {}),
}))
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => h.db }))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => h.db }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s }))
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: h.event }))
vi.mock('@/lib/wallet/wallet', () => ({
  getTemplateCharge: vi.fn(async () => ({ category: 'marketing', pricePaise: 78 })),
  chargeTemplateSend: h.charge,
  refundTemplateCharge: h.refund,
  stampChargeReference: vi.fn(async () => {}),
}))

import * as rules from '@/lib/automations/meta-send'
import * as bots from '@/lib/flows/meta-send'
import { resolveAudience } from './broadcast-launch'
import { AUTH_TEMPLATE_NEEDS_PHONE } from './recipient'

const ID = 'IN.1199669462526114'
const who = { accountId: 'a', userId: 'u', conversationId: 'v', contactId: 'c' }
const buttons = [{ id: 'y', title: 'Yes' }]
const sections = [{ title: 'S', rows: [{ id: 'r', title: 'Row' }] }]
const fetchMock = vi.fn()
const sentBody = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body as string)
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
let db: FakeDb

beforeEach(() => {
  vi.clearAllMocks()
  fetchMock.mockReset().mockImplementation(async () => reply(200, { messages: [{ id: 'wamid.out' }] }))
  vi.stubGlobal('fetch', fetchMock)
  db = createFakeDb({
    whatsapp_config: [{ account_id: 'a', phone_number_id: 'pn', access_token: 't' }],
    contacts: [{ id: 'c', account_id: 'a', phone: '', name: 'Asha', wa_user_id: ID }],
    conversations: [{ id: 'v', account_id: 'a', contact_id: 'c', channel: 'whatsapp' }],
    message_templates: [],
    messages: [],
  })
  h.db = db
})
afterEach(() => vi.unstubAllGlobals())

const senders: [string, () => Promise<{ whatsapp_message_id: string }>][] = [
  ['rule: text', () => rules.engineSendText({ ...who, text: 'hi' })],
  ['rule: template', () => rules.engineSendTemplate({ ...who, templateName: 'promo' })],
  ['rule: buttons', () => rules.engineSendInteractive({ ...who, payload: { kind: 'buttons', body: 'b', buttons } })],
  ['rule: list', () => rules.engineSendInteractive({ ...who, payload: { kind: 'list', body: 'b', button_label: 'Open', sections } })],
  ['chatbot: text', () => bots.engineSendText({ ...who, text: 'hi' })],
  ['chatbot: image', () => bots.engineSendMedia({ ...who, kind: 'image', link: 'https://x.test/a.png' })],
  ['chatbot: buttons', () => bots.engineSendInteractiveButtons({ ...who, bodyText: 'b', buttons })],
  ['chatbot: list', () => bots.engineSendInteractiveList({ ...who, bodyText: 'b', buttonLabel: 'Open', sections })],
]

describe.each(senders)('%s', (_name, send) => {
  it('goes to the user id and is saved in the chat', async () => {
    expect((await send()).whatsapp_message_id).toBe('wamid.out')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(sentBody()).toMatchObject({ recipient: ID })
    expect(sentBody()).not.toHaveProperty('to')
    expect(db.tables.messages).toHaveLength(1)
    expect(db.tables.contacts[0].phone).toBe('')
  })
  it('uses the phone number when it is known', async () => {
    db.tables.contacts[0].phone = '+91 98000 00000'
    await send()
    expect(sentBody()).toMatchObject({ to: '919800000000' })
    expect(sentBody()).not.toHaveProperty('recipient')
  })
  it('refuses a contact with neither, or of another account', async () => {
    db.tables.contacts[0].wa_user_id = null
    await expect(send()).rejects.toThrow('no phone number')
    db.tables.contacts[0].account_id = 'b'
    await expect(send()).rejects.toThrow('not found')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(h.charge).not.toHaveBeenCalled()
  })
  it('tries a refused user id only once and saves nothing', async () => {
    fetchMock.mockImplementation(async () =>
      reply(400, { error: { message: '(#131030) Recipient phone number not in allowed list', code: 131030 } }))
    await expect(send()).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(db.tables.messages).toHaveLength(0)
    expect(h.refund).toHaveBeenCalledTimes(h.charge.mock.calls.length)
  })
})

describe('rule: login code template', () => {
  beforeEach(() => {
    db.tables.message_templates = [{ account_id: 'a', name: 'otp', language: 'en_US', category: 'Authentication' }]
  })
  it('is refused before the wallet is charged', async () => {
    await expect(rules.engineSendTemplate({ ...who, templateName: 'otp' })).rejects.toThrow(AUTH_TEMPLATE_NEEDS_PHONE)
    expect(h.charge).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

it('never reports the user id as a phone number to webhooks', async () => {
  await rules.engineSendText({ ...who, text: 'hi' })
  expect(h.event).toHaveBeenCalledWith(db, 'a', 'message.sent', expect.objectContaining({ phone: null }))
})

it('a campaign keeps every hidden number, and drops Instagram-only, opted-out and repeated contacts', async () => {
  const c = (id: string, over: object) => ({ id, account_id: 'a', phone: '', wa_user_id: null, ...over })
  db.tables.contacts = [
    c('hidden1', { wa_user_id: 'IN.1' }),
    c('hidden2', { wa_user_id: 'IN.2' }),
    c('instagram', { instagram_igsid: '9' }),
    c('phone', { phone: '+91 98000 00000' }),
    c('same-phone', { phone: '919800000000' }),
    c('opted-out', { wa_user_id: 'IN.3', allow_campaign: false }),
    c('other-account', { wa_user_id: 'IN.4', account_id: 'b' }),
  ]
  const { contacts, optedOut } = await resolveAudience(db as unknown as SupabaseClient, 'a', 'u', {
    type: 'contacts',
    contactIds: db.tables.contacts.map((x) => x.id as string),
  })
  expect(contacts.map((x) => x.id)).toEqual(['hidden1', 'hidden2', 'phone'])
  expect(optedOut).toBe(1)
})
