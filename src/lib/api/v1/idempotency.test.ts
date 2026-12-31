import { beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryDb } from '@/lib/test/memory-db'
import { withIdempotency } from './idempotency'
import { fail, ok } from './respond'

let mem: ReturnType<typeof memoryDb>
const work = vi.fn()
const call = (key: string | null, { body = '{"a":1}', path = '/x', keyId = 'k' } = {}) =>
  withIdempotency(
    new Request(`http://h${path}`, { method: 'POST', body, headers: key === null ? {} : { 'Idempotency-Key': key } }),
    { supabase: mem.client as never, keyId },
    work,
  )
const code = async (r: Response) => (await r.json()).error.code
const rows = () => mem.tables.api_idempotency_keys ?? []

beforeEach(() => {
  mem = memoryDb()
  let n = 0
  work.mockReset().mockImplementation(async () => ok({ n: ++n }, 201))
})

describe('withIdempotency', () => {
  it('does nothing without the header', async () => {
    await call(null)
    await call(null)
    expect(work).toHaveBeenCalledTimes(2)
    expect(rows()).toEqual([])
  })
  it('works once and repeats the first answer', async () => {
    const first = await call('order-1')
    const again = await call('order-1')
    expect(work).toHaveBeenCalledTimes(1)
    expect(again.status).toBe(201)
    expect(again.headers.get('idempotency-replayed')).toBe('true')
    expect(first.headers.get('idempotency-replayed')).toBeNull()
    expect(await again.json()).toEqual(await first.json())
  })
  it('lets one of five simultaneous requests in', async () => {
    const all = await Promise.all(Array.from({ length: 5 }, () => call('same')))
    expect(work).toHaveBeenCalledTimes(1)
    expect(all.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409])
    expect(all.find((r) => r.status === 409)!.headers.get('retry-after')).toBe('5')
  })
  it('refuses the key for another body or endpoint', async () => {
    await call('k1')
    expect(await code(await call('k1', { body: '{"a":2}' }))).toBe('idempotency_key_reused')
    expect(await code(await call('k1', { path: '/y' }))).toBe('idempotency_key_reused')
    expect(work).toHaveBeenCalledTimes(1)
  })
  it('keeps API keys apart', async () => {
    await call('k1')
    await call('k1', { keyId: 'other' })
    expect(work).toHaveBeenCalledTimes(2)
  })
  it('frees the key after a 4xx, which did nothing', async () => {
    work.mockResolvedValueOnce(fail('session_expired', 'x', 409))
    expect((await call('k1')).status).toBe(409)
    expect((await call('k1')).status).toBe(201)
  })
  it('never repeats work that failed halfway', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    work.mockResolvedValueOnce(fail('chatbot_failed', 'x', 502))
    expect((await call('k1')).status).toBe(502)
    expect((await call('k1')).status).toBe(502)
    work.mockRejectedValueOnce(new Error('boom'))
    expect((await call('k2')).status).toBe(500)
    expect((await call('k2')).status).toBe(500)
    expect(work).toHaveBeenCalledTimes(2)
  })
  it('forgets after 24 hours', async () => {
    await call('k1')
    rows()[0].created_at = new Date(Date.now() - 24.1 * 3_600_000).toISOString()
    await call('k1')
    expect(work).toHaveBeenCalledTimes(2)
  })
  it.each(['', 'has space', 'x'.repeat(256)])('rejects the key %j', async (key) => {
    expect((await call(key)).status).toBe(400)
    expect(work).not.toHaveBeenCalled()
  })
  it('does nothing when the table is missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const chain: Record<string, unknown> = { then: (r: (v: unknown) => void) => r({ error: { code: 'PGRST205', message: 'no table' } }) }
    for (const m of ['delete', 'eq', 'lt', 'insert']) chain[m] = () => chain
    mem.client.from = (() => chain) as never
    expect(await code(await call('k1'))).toBe('idempotency_unavailable')
    expect(work).not.toHaveBeenCalled()
  })
})
