import { beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/v1/respond'
import { memoryDb } from '@/lib/test/memory-db'
import { buildSendComponents } from '@/lib/whatsapp/template-send-builder'
import type { MessageTemplate } from '@/types'

const h = vi.hoisted(() => ({ key: vi.fn() }))
vi.mock('@/lib/auth/api-context', () => ({ requireApiKey: h.key }))
import { GET } from './route'

const row = (over: object) => ({
  id: 'x', user_id: 'u', account_id: 'a', name: 't', category: 'Utility', language: 'en',
  status: 'APPROVED', body_text: 'Hi', ...over,
})
let mem: ReturnType<typeof memoryDb>
const get = async () => {
  const res = await GET(new Request('http://x'))
  return { status: res.status, body: await res.json() }
}
beforeEach(() => {
  mem = memoryDb()
  h.key.mockReset().mockResolvedValue({ supabase: mem.client, accountId: 'a', keyId: 'k' })
})

it('lists only approved templates of the account, without internal columns', async () => {
  mem.tables.message_templates = [
    row({ name: 'ok' }),
    row({ name: 'waiting', status: 'PENDING' }),
    row({ name: 'other_account', account_id: 'b' }),
  ]
  expect((await get()).body).toEqual({
    data: [{ name: 'ok', language: 'en', category: 'Utility', body: 'Hi', variables: [] }],
  })
  expect(h.key).toHaveBeenCalledWith(expect.anything(), 'messages:send')
})

it('says every value a send needs, and where it goes', async () => {
  mem.tables.message_templates = [
    row({
      header_type: 'text', header_content: 'Order {{1}}', body_text: 'Hi {{1}}, pay {{2}}',
      buttons: [
        { type: 'QUICK_REPLY', text: 'Ok' },
        { type: 'URL', text: 'Pay', url: 'https://x.in/{{1}}' },
        { type: 'URL', text: 'Site', url: 'https://x.in' },
      ],
    }),
  ]
  expect((await get()).body.data[0].variables).toEqual([
    { in: 'header', name: '1' },
    { in: 'body', name: '1' },
    { in: 'body', name: '2' },
    { in: 'button', index: 1, text: 'Pay' },
  ])
})

it('asks for header media only when the template has none saved', async () => {
  mem.tables.message_templates = [
    row({ name: 'a', header_type: 'image' }),
    row({ name: 'b', header_type: 'image', header_media_url: 'https://x.in/a.png' }),
  ]
  const { data } = (await get()).body
  expect(data.map((t: { variables: unknown }) => t.variables)).toEqual([
    [{ in: 'header_media', format: 'image' }],
    [],
  ])
})

it('still lists the others when a link button has no url', async () => {
  mem.tables.message_templates = [
    row({ name: 'a_damaged', buttons: [{ type: 'URL', text: 'Pay' }] }),
    row({ name: 'b_good' }),
  ]
  const { status, body } = await get()
  expect(status).toBe(200)
  expect(body.data.map((t: { name: string }) => t.name)).toEqual(['a_damaged', 'b_good'])
})

it('asks for a login code once: in the body, or on the button if the body has no variable', async () => {
  const buttons = [{ type: 'OTP', otp_type: 'COPY_CODE', text: 'Copy code' }]
  const noVariable = row({ name: 'b', body_text: 'Your code', buttons })
  mem.tables.message_templates = [row({ name: 'a', body_text: '{{1}} is your code', buttons }), noVariable]
  const { data } = (await get()).body
  expect(data.map((t: { variables: unknown }) => t.variables)).toEqual([
    [{ in: 'body', name: '1' }],
    [{ in: 'button', index: 0, text: 'Copy code' }],
  ])
  // The send code agrees.
  const t = noVariable as unknown as MessageTemplate
  expect(() => buildSendComponents(t, {})).toThrow()
  expect(() => buildSendComponents(t, { buttonParams: { 0: '1234' } })).not.toThrow()
})

it('needs the scope', async () => {
  h.key.mockRejectedValue(new ApiError('forbidden', 'no scope', 403))
  expect((await get()).status).toBe(403)
})
