import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/v1/respond'
import { memoryDb } from '@/lib/test/memory-db'

const h = vi.hoisted(() => ({ db: null as unknown, key: vi.fn(), contact: vi.fn(), trigger: vi.fn() }))
vi.mock('@/lib/auth/api-context', () => ({ requireApiKey: h.key }))
vi.mock('@/lib/contacts/whatsapp-identity', () => ({ findContactByRecipient: h.contact }))
vi.mock('@/lib/flows/trigger', async () => {
  class TriggerError extends Error {
    constructor(readonly code: string, message: string, readonly status: number) { super(message) }
  }
  return { TriggerError, triggerChatbot: h.trigger }
})
import { TriggerError } from '@/lib/flows/trigger'
import { GET } from './route'
import { POST } from './[id]/trigger/route'

let mem: ReturnType<typeof memoryDb>
const post = async (body: unknown) => {
  const res = await POST(
    new Request('http://x', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }),
    { params: Promise.resolve({ id: 'bot' }) },
  )
  return { status: res.status, body: await res.json() }
}
beforeEach(() => {
  mem = memoryDb()
  mem.tables.conversations = [
    { id: 'ig', account_id: 'a', contact_id: 'c', channel: 'instagram', created_at: '1' },
    { id: 'wa', account_id: 'a', contact_id: 'c', channel: 'whatsapp', created_at: '2' },
  ]
  h.key.mockReset().mockResolvedValue({ supabase: mem.client, accountId: 'a', keyId: 'k' })
  h.contact.mockReset().mockResolvedValue({ contact: { id: 'c' }, missingCountryCode: false })
  h.trigger.mockReset().mockResolvedValue({ runId: 'r' })
})

describe('POST /api/v1/chatbots/{id}/trigger', () => {
  it('starts it in the WhatsApp chat of the number', async () => {
    expect(await post({ to: '+91 73055 04500' })).toEqual({
      status: 201, body: { data: { run_id: 'r', chatbot_id: 'bot', contact_id: 'c', conversation_id: 'wa' } },
    })
    expect(h.key).toHaveBeenCalledWith(expect.anything(), 'messages:send')
    expect(h.trigger).toHaveBeenCalledWith({ accountId: 'a', flowId: 'bot', conversationId: 'wa', replaceRunning: false, startedBy: { source: 'api', id: 'k' } })
  })
  it.each(['not json', '[1]', '{}', '{"to":5}', '{"to":"abc"}', '{"to":"+917305504500","replace_running":"yes"}'])('rejects %s', async (body) => {
    expect((await post(body)).status).toBe(400)
    expect(h.trigger).not.toHaveBeenCalled()
  })
  it('says when the number or its chat is unknown', async () => {
    mem.tables.conversations = []
    expect((await post({ to: '+917305504500' })).body.error.code).toBe('conversation_not_found')
    h.contact.mockResolvedValue({ contact: null, missingCountryCode: false })
    expect((await post({ to: '+917305504500' })).body.error.code).toBe('contact_not_found')
  })
  it('passes on refusals', async () => {
    h.trigger.mockRejectedValue(new TriggerError('session_expired', 'too late', 409))
    expect(await post({ to: '+917305504500' })).toEqual({ status: 409, body: { error: { code: 'session_expired', message: 'too late' } } })
    h.key.mockRejectedValue(new ApiError('forbidden', 'no scope', 403))
    expect((await post({ to: '+917305504500' })).status).toBe(403)
  })
})

it('GET lists only the active chatbots of the account', async () => {
  mem.tables.flows = [
    { id: '1', name: 'A', account_id: 'a', status: 'active' },
    { id: '2', name: 'B', account_id: 'a', status: 'draft' },
    { id: '3', name: 'C', account_id: 'b', status: 'active' },
  ]
  const { data } = await (await GET(new Request('http://x'))).json()
  expect(data.map((f: { id: string }) => f.id)).toEqual(['1'])
})
