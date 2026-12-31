import { beforeEach, expect, it, vi } from 'vitest'
import { memoryDb } from '@/lib/test/memory-db'

const h = vi.hoisted(() => ({ key: vi.fn() }))
vi.mock('@/lib/auth/api-context', () => ({ requireApiKey: h.key }))
import { GET } from './route'

let mem: ReturnType<typeof memoryDb>
const get = async (id: string) => {
  const res = await GET(new Request('http://x'), { params: Promise.resolve({ id }) })
  return { status: res.status, body: await res.json() }
}
beforeEach(() => {
  mem = memoryDb()
  mem.tables.conversations = [{ id: 'v', account_id: 'a' }, { id: 'other', account_id: 'b' }]
  h.key.mockReset().mockResolvedValue({ supabase: mem.client, accountId: 'a', keyId: 'k' })
})

it('lists the runs of the conversation, newest first, without their answers', async () => {
  const run = { account_id: 'a', conversation_id: 'v', flow_id: 'f', flows: { name: 'Onboarding' }, vars: { secret: 1 } }
  mem.tables.flow_runs = [
    { ...run, id: '1', status: 'completed', started_at: '2026-01-01', ended_at: '2026-01-02' },
    { ...run, id: '2', status: 'active', started_at: '2026-01-03', ended_at: null },
    { ...run, id: '3', conversation_id: 'x', status: 'active', started_at: '2026-01-04', ended_at: null },
  ]
  const { data } = (await get('v')).body
  expect(data.map((r: { id: string }) => r.id)).toEqual(['2', '1'])
  expect(data[1]).toEqual({
    id: '1', chatbot_id: 'f', chatbot_name: 'Onboarding', status: 'completed', started_at: '2026-01-01', ended_at: '2026-01-02',
  })
  expect(h.key).toHaveBeenCalledWith(expect.anything(), 'messages:read')
})

it("hides another account's conversation", async () => {
  expect((await get('other')).status).toBe(404)
})
