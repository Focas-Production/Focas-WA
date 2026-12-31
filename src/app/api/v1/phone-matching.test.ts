// Whom the public API reaches for a phone number: never someone else.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryDb } from '@/lib/test/memory-db'

const h = vi.hoisted(() => ({ key: vi.fn(), trigger: vi.fn(), typing: vi.fn(), send: vi.fn() }))
vi.mock('@/lib/auth/api-context', () => ({ requireApiKey: h.key }))
vi.mock('@/lib/flows/trigger', () => ({ TriggerError: class extends Error {}, triggerChatbot: h.trigger }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s }))
vi.mock('@/lib/whatsapp/meta-api', () => ({ sendTypingIndicator: h.typing }))
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: vi.fn() }))
vi.mock('@/lib/contacts/tag-events', () => ({}))
vi.mock('@/lib/whatsapp/send-message', () => ({
  SendMessageError: class extends Error {
    constructor(readonly code: string, message: string, readonly status: number) { super(message) }
  },
  validateSendMessageParams: vi.fn(),
  sendMessageToConversation: h.send,
}))
import { findOrCreateContact } from '@/lib/api/v1/contacts'
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation'
import { POST as trigger } from './chatbots/[id]/trigger/route'
import { POST as contacts } from './contacts/route'
import { POST as messages } from './messages/route'
import { POST as typing } from './typing/route'

let mem: ReturnType<typeof memoryDb>
const db = () => mem.client as never
const save = (id: string, phone: string, account_id = 'a') => {
  mem.tables.contacts.push({ id, account_id, phone, phone_normalized: phone.replace(/\D/g, ''), name: id })
  mem.tables.conversations.push({ id: `chat-${id}`, account_id, contact_id: id, channel: 'whatsapp', created_at: '1' })
}
type Handler = (r: Request, c: { params: Promise<{ id: string }> }) => Promise<Response>
const post = async (route: unknown, body: unknown, headers = {}) => {
  const res = await (route as Handler)(
    new Request('http://x/y', { method: 'POST', body: JSON.stringify(body), headers }),
    { params: Promise.resolve({ id: 'bot' }) },
  )
  const json = await res.json()
  return { status: res.status, code: json.error?.code, message: json.error?.message, data: json.data }
}
const FULL = '+919876543210'
const LOOKALIKE = '+918876543210' // same last 8 digits

beforeEach(() => {
  vi.resetAllMocks()
  mem = memoryDb()
  Object.assign(mem.tables, { contacts: [], conversations: [], messages: [], whatsapp_config: [{ id: 'w', account_id: 'a', user_id: 'o' }] })
  h.key.mockResolvedValue({ supabase: mem.client, accountId: 'a', keyId: 'k' })
  h.trigger.mockResolvedValue({ runId: 'r' })
  h.send.mockResolvedValue({ messageId: 'm', whatsappMessageId: 'wamid' })
})

describe('chatbot trigger', () => {
  it('picks the right one of two lookalikes', async () => {
    save('wrong', LOOKALIKE)
    save('right', FULL)
    for (const to of [FULL, '919876543210', '+91 98765-43210']) {
      expect((await post(trigger, { to })).data.contact_id).toBe('right')
    }
  })
  it('does not fall back to a lookalike', async () => {
    save('wrong', LOOKALIKE)
    expect(await post(trigger, { to: FULL })).toMatchObject({ status: 404, code: 'contact_not_found' })
    expect(h.trigger).not.toHaveBeenCalled()
  })
  it('asks for the country code when that is all that is missing', async () => {
    save('right', FULL)
    const r = await post(trigger, { to: '9876543210' })
    expect(r).toMatchObject({ status: 404, code: 'contact_not_found' })
    expect(r.message).toContain('country code')
    expect(h.trigger).not.toHaveBeenCalled()
  })
  it.each(['9876543210', '09876543210', '98765 43210'])('finds a contact saved as %s', async (saved) => {
    save('right', saved)
    expect((await post(trigger, { to: FULL })).data.contact_id).toBe('right')
  })
  it('stays inside the account', async () => {
    save('theirs', FULL, 'b')
    expect((await post(trigger, { to: FULL })).status).toBe(404)
  })
  it('says 500, not "no such contact", when the lookup fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const from = mem.client.from
    mem.client.from = ((t: string) => {
      const b = from(t)
      if (t === 'contacts') b.like = async () => ({ data: null, error: { message: 'down' } })
      return b
    }) as typeof from
    expect((await post(trigger, { to: FULL })).status).toBe(500)
  })
  it('starts once for a repeated request', async () => {
    save('right', FULL)
    const again = { 'Idempotency-Key': 'deal-1' }
    const first = await post(trigger, { to: FULL }, again)
    expect(await post(trigger, { to: FULL }, again)).toEqual(first)
    expect(h.trigger).toHaveBeenCalledTimes(1)
  })
})

describe('messages', () => {
  it('neither writes to nor renames a lookalike', async () => {
    save('wrong', LOOKALIKE)
    const r = await post(messages, { to: FULL, text: 'Hi', name: 'Asha' })
    expect(r.status).toBe(201)
    expect(r.data).toMatchObject({ contact_created: true })
    expect(mem.tables.contacts).toHaveLength(2)
    expect(mem.tables.contacts[0]).toMatchObject({ id: 'wrong', name: 'wrong' })
    expect(mem.tables.contacts[1]).toMatchObject({ phone: '919876543210', name: 'Asha' })
  })
  it('refuses a number that only lacks its country code', async () => {
    save('right', FULL)
    expect(await post(messages, { to: '9876543210', text: 'Hi' })).toMatchObject({ status: 400, code: 'country_code_missing' })
    expect(h.send).not.toHaveBeenCalled()
    expect(mem.tables.contacts).toHaveLength(1)
  })
  it('takes a "+" to mean the number is complete', async () => {
    save('indian', '+916591234567')
    expect((await post(messages, { to: '+6591234567', text: 'Hi' })).data).toMatchObject({ contact_created: true })
  })
  it('makes no duplicate of a contact saved without country code', async () => {
    save('right', '9876543210')
    expect((await post(messages, { to: FULL, text: 'Hi' })).data).toMatchObject({ contact_id: 'right', contact_created: false })
  })
  it('sends once for a repeated request', async () => {
    const again = { 'Idempotency-Key': 'deal-1' }
    await post(messages, { to: FULL, text: 'Hi' }, again)
    await post(messages, { to: FULL, text: 'Hi' }, again)
    expect(h.send).toHaveBeenCalledTimes(1)
  })
})

it('typing is not shown to a lookalike', async () => {
  save('wrong', LOOKALIKE)
  expect((await post(typing, { to: FULL })).data).toEqual({ shown: false, reason: 'unknown_contact' })
})

it('contacts: a lookalike is someone new, a missing country code is refused', async () => {
  save('wrong', LOOKALIKE)
  expect((await post(contacts, { phone: FULL })).status).toBe(201)
  expect(await post(contacts, { phone: '9876543210' })).toMatchObject({ status: 400, code: 'country_code_missing' })
  expect(await findOrCreateContact(db(), 'a', 'o', { phone: FULL })).toMatchObject({ created: false })
})

it('Shopify still matches numbers without a country code', async () => {
  save('right', FULL)
  expect(await resolveConversationByPhone(db(), 'a', '9876543210', null, { looseMatch: true })).toMatchObject({ contactId: 'right', contactCreated: false })
})
