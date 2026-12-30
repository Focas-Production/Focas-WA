// Replying to a customer who hides their number: the API, and asking for it.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import { createFakeDb, type FakeDb } from '@/lib/triage/fake-db'

const sendInteractiveObject = vi.hoisted(() => vi.fn(async () => ({ messageId: 'wamid.out' })))
vi.mock('@/lib/whatsapp/meta-api', async (original) => ({
  ...(await original<typeof import('@/lib/whatsapp/meta-api')>()),
  sendInteractiveObject,
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s }))
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: vi.fn() }))

import { requestPhoneNumber } from './request-number'
import { resolveConversationByPhone } from './resolve-conversation'

const ID = 'IN.1199669462526114'
let db: FakeDb
const client = () => db as unknown as SupabaseClient
const ask = (over: Record<string, unknown> = {}) =>
  requestPhoneNumber(client(), { accountId: 'a', contactId: 'c1', text: 'Your number?', ...over })

beforeEach(() => {
  sendInteractiveObject.mockClear()
  db = createFakeDb({
    whatsapp_config: [{ account_id: 'a', user_id: 'o', phone_number_id: 'pn', access_token: 't' }],
    contacts: [{ id: 'c1', account_id: 'a', phone: '', name: 'Asha', wa_user_id: ID }],
    conversations: [{ id: 'v1', account_id: 'a', contact_id: 'c1', channel: 'whatsapp' }],
    messages: [{ id: 'm1', conversation_id: 'v1', sender_type: 'customer', created_at: new Date().toISOString() }],
    whatsapp_calls: [],
  })
})

describe('API "to"', () => {
  it('finds the chat by user id', async () => {
    expect(await resolveConversationByPhone(client(), 'a', ID)).toEqual({ conversationId: 'v1', contactId: 'c1', contactCreated: false })
  })
  it('creates a contact for an unknown user id, not with the id as phone', async () => {
    const r = await resolveConversationByPhone(client(), 'a', 'IN.55')
    expect(r.contactCreated).toBe(true)
    expect(db.tables.contacts[1]).toMatchObject({ phone: '', wa_user_id: 'IN.55', name: 'WhatsApp customer' })
  })
  it('stays inside the account and refuses nonsense', async () => {
    db.tables.contacts[0].account_id = 'other'
    expect((await resolveConversationByPhone(client(), 'a', ID)).contactId).not.toBe('c1')
    await expect(resolveConversationByPhone(client(), 'a', 'IN.')).rejects.toMatchObject({ status: 400 })
  })
})

describe('asking for the number', () => {
  it('sends the request to the user id and shows it in the chat', async () => {
    await ask()
    expect(sendInteractiveObject).toHaveBeenCalledWith(expect.objectContaining({
      to: ID,
      interactive: { type: 'request_contact_info', body: { text: 'Your number?' }, action: { name: 'request_contact_info' } },
    }))
    expect(db.tables.messages[1]).toMatchObject({ sender_type: 'agent', message_id: 'wamid.out', content_text: '📱 Your number?' })
  })
  it.each([
    ['the last message is too old', 409, () => { db.tables.messages[0].created_at = '2020-01-01T00:00:00Z' }],
    ['the number is already known', 409, () => { db.tables.contacts[0].phone = '919800000000' }],
    ['the contact is in another account', 404, () => { db.tables.contacts[0].account_id = 'b' }],
    ['the contact is on Instagram only', 404, () => { db.tables.contacts[0].wa_user_id = null }],
  ])('refuses when %s', async (_name, status, arrange) => {
    arrange()
    await expect(ask()).rejects.toMatchObject({ status })
    expect(sendInteractiveObject).not.toHaveBeenCalled()
  })
  it('refuses an empty or too long text, and passes on WhatsApp errors', async () => {
    await expect(ask({ text: ' ' })).rejects.toMatchObject({ status: 400 })
    await expect(ask({ text: 'x'.repeat(1025) })).rejects.toMatchObject({ status: 400 })
    sendInteractiveObject.mockRejectedValueOnce(new Error('nope'))
    await expect(ask()).rejects.toMatchObject({ status: 502 })
    expect(db.tables.messages).toHaveLength(1)
  })
})
