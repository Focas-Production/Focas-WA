// The public API given a user id (BSUID) in `to`: typing and chatbot trigger.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryDb } from '@/lib/test/memory-db'

const h = vi.hoisted(() => ({ key: vi.fn(), trigger: vi.fn(), typing: vi.fn() }))
vi.mock('@/lib/auth/api-context', () => ({ requireApiKey: h.key }))
vi.mock('@/lib/flows/trigger', () => ({ TriggerError: class extends Error {}, triggerChatbot: h.trigger }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s }))
vi.mock('@/lib/whatsapp/meta-api', () => ({ sendTypingIndicator: h.typing }))
import { POST as trigger } from './chatbots/[id]/trigger/route'
import { POST as typing } from './typing/route'

const ID = 'IN.1199669462526114'
const req = (to: string) => new Request('http://x', { method: 'POST', body: JSON.stringify({ to }) })
let mem: ReturnType<typeof memoryDb>

beforeEach(() => {
  vi.resetAllMocks()
  mem = memoryDb()
  Object.assign(mem.tables, {
    contacts: [
      { id: 'other', account_id: 'b', phone: '', wa_user_id: 'IN.99' },
      { id: 'c', account_id: 'a', phone: '', wa_user_id: ID },
    ],
    conversations: [{ id: 'v', account_id: 'a', contact_id: 'c', channel: 'whatsapp', created_at: '1' }],
    messages: [{ conversation_id: 'v', sender_type: 'customer', message_id: 'wamid.in', created_at: new Date().toISOString() }],
    whatsapp_config: [{ account_id: 'a', phone_number_id: 'pn', access_token: 't' }],
  })
  h.key.mockResolvedValue({ supabase: mem.client, accountId: 'a', keyId: 'k' })
  h.trigger.mockResolvedValue({ runId: 'r' })
})

describe('chatbot trigger', () => {
  const post = (to: string) => trigger(req(to), { params: Promise.resolve({ id: 'bot' }) })
  it('starts in the chat of that user id', async () => {
    expect((await post(` ${ID} `)).status).toBe(201)
    expect(h.trigger).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'v' }))
  })
  it.each([['IN.99', 404], ['IN.404', 404], ['IN.', 400], ['in.1199669462526114', 400], ['', 400]])('refuses %j with %i', async (to, status) => {
    expect((await post(to)).status).toBe(status)
    expect(h.trigger).not.toHaveBeenCalled()
  })
})

describe('typing', () => {
  const post = async (to: string) => (await (await typing(req(to))).json()).data
  it('shows in the chat of that user id', async () => {
    expect(await post(ID)).toEqual({ shown: true })
    expect(h.typing).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'wamid.in' }))
  })
  it('does not reach another account, or a chat older than 24 hours', async () => {
    expect(await post('IN.99')).toEqual({ shown: false, reason: 'unknown_contact' })
    mem.tables.messages[0].created_at = '2020-01-01T00:00:00Z'
    expect(await post(ID)).toEqual({ shown: false, reason: 'session_expired' })
    expect(h.typing).not.toHaveBeenCalled()
  })
})
