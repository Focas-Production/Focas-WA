import { beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/v1/respond'
import { memoryDb } from '@/lib/test/memory-db'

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

it('needs the scope', async () => {
  h.key.mockRejectedValue(new ApiError('forbidden', 'no scope', 403))
  expect((await get()).status).toBe(403)
})
