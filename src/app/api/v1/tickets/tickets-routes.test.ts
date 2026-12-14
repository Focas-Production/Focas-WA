// Route-level tests for the ticket APIs the LMS (and the CRM page) call.
// Real route handlers + real lib/tickets/server; only auth and the DB are
// faked (in-memory), and webhook delivery is captured.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createFakeDb, type FakeDb } from '@/lib/triage/fake-db'

const h = vi.hoisted(() => ({
  db: null as unknown as FakeDb,
  scopes: ['tickets:read', 'tickets:write'] as string[],
  apiAccount: 'acct-1',
  role: 'agent' as 'viewer' | 'agent' | 'admin' | 'owner',
  userId: 'u-1',
  dispatch: vi.fn(),
}))

vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: h.dispatch }))
vi.mock('@/lib/auth/api-context', async () => {
  const { unauthorized, forbidden } = await import('@/lib/api/v1/respond')
  return {
    requireApiKey: async (request: Request, scope: string) => {
      if (request.headers.get('authorization') !== 'Bearer good') throw unauthorized()
      if (!h.scopes.includes(scope)) throw forbidden(`API key lacks scope ${scope}`)
      return { authType: 'api_key', supabase: h.db, accountId: h.apiAccount, keyId: 'k', scopes: h.scopes, createdBy: null }
    },
  }
})
vi.mock('@/lib/auth/account', async () => {
  const { NextResponse } = await import('next/server')
  const rank = { viewer: 0, agent: 1, admin: 2, owner: 3 }
  class Forbidden extends Error {}
  return {
    requireRole: async (min: keyof typeof rank) => {
      if (rank[h.role] < rank[min]) throw new Forbidden('forbidden')
      return { supabase: h.db, userId: h.userId, accountId: 'acct-1', role: h.role, account: { id: 'acct-1', name: 'A' } }
    },
    toErrorResponse: (err: unknown) =>
      NextResponse.json({ error: String(err) }, { status: err instanceof Forbidden ? 403 : 500 }),
  }
})
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => h.db }))

import { GET as listTickets } from './route'
import { GET as getTicket, PATCH as patchTicket } from './[id]/route'
import { POST as postNote } from './[id]/notes/route'
import { DELETE as deleteNote } from './[id]/notes/[noteId]/route'
import { PATCH as dashPatch } from '@/app/api/tickets/[id]/route'
import { POST as dashPostNote } from '@/app/api/tickets/[id]/notes/route'
import { DELETE as dashDeleteNote } from '@/app/api/tickets/[id]/notes/[noteId]/route'

const BASE = 'https://wa.focasedu.online'
const auth = { authorization: 'Bearer good' }
const params = <T extends object>(p: T) => ({ params: Promise.resolve(p) })
function req(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  return new Request(`${BASE}${path}`, {
    method: init.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(init.headers ?? auth) },
    body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
  })
}

function ticket(i: number, over: Record<string, unknown> = {}) {
  const ts = new Date(Date.UTC(2026, 11, 14, 8, 0, i)).toISOString()
  return {
    id: `t-${i}`, account_id: 'acct-1', conversation_id: `conv-${i}`, contact_id: `c-${i}`,
    priority: 'high', status: 'open', category: 'payment', summary: 's', reason: 'r',
    last_message_text: 'm', message_count: 1, alert_sent_at: null, alert_error: null,
    resolved_at: null, last_message_at: ts, created_at: ts, updated_at: ts,
    contacts: { name: `Student ${i}`, phone: `+91730550${String(i).padStart(4, '0')}` },
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  h.scopes = ['tickets:read', 'tickets:write']
  h.apiAccount = 'acct-1'
  h.role = 'agent'
  h.db = createFakeDb({ tickets: [ticket(1), ticket(2, { priority: 'normal', status: 'resolved' }), ticket(3, { account_id: 'other' })], ticket_notes: [] })
})

describe('GET /api/v1/tickets', () => {
  it('lists only this account\'s tickets, with medium (not normal) and notes', async () => {
    const res = await listTickets(req('/api/v1/tickets'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.map((t: { id: string }) => t.id).sort()).toEqual(['t-1', 't-2'])
    expect(body.data.find((t: { id: string }) => t.id === 't-2').priority).toBe('medium')
    expect(body.data[0].notes).toEqual([])
  })

  it('filters by status (incl. "active") and priority (accepts medium)', async () => {
    const active = await (await listTickets(req('/api/v1/tickets?status=active'))).json()
    expect(active.data.map((t: { id: string }) => t.id)).toEqual(['t-1'])
    const medium = await (await listTickets(req('/api/v1/tickets?priority=medium'))).json()
    expect(medium.data.map((t: { id: string }) => t.id)).toEqual(['t-2'])
  })

  it('rejects bad status / priority / updated_since with 400', async () => {
    for (const q of ['status=pending', 'priority=urgent', 'updated_since=yesterday']) {
      const res = await listTickets(req(`/api/v1/tickets?${q}`))
      expect(res.status).toBe(400)
      expect((await res.json()).error.code).toBe('bad_request')
    }
  })

  it('updated_since pages oldest-change-first with has_more + cursor', async () => {
    h.db.tables.tickets = Array.from({ length: 5 }, (_, i) => ticket(i))
    const p1 = await (await listTickets(req('/api/v1/tickets?updated_since=2026-01-01T00:00:00Z&limit=2'))).json()
    expect(p1.data.map((t: { id: string }) => t.id)).toEqual(['t-0', 't-1'])
    expect(p1.meta.has_more).toBe(true)
    expect(p1.meta.next_updated_since).toBe(p1.data[1].updated_at)
    const p3 = await (await listTickets(req(`/api/v1/tickets?updated_since=${encodeURIComponent(ticket(4).updated_at)}&limit=2`))).json()
    expect(p3.data.map((t: { id: string }) => t.id)).toEqual(['t-4'])
    expect(p3.meta.has_more).toBe(false)
  })

  it('caps limit at 200 and ignores junk limits', async () => {
    h.db.tables.tickets = Array.from({ length: 250 }, (_, i) => ticket(i))
    const big = await (await listTickets(req('/api/v1/tickets?limit=9999'))).json()
    expect(big.data).toHaveLength(200)
    const junk = await (await listTickets(req('/api/v1/tickets?limit=abc'))).json()
    expect(junk.data).toHaveLength(100)
  })

  it('loads notes for a big page in batches (250 tickets → all notes present)', async () => {
    h.db.tables.tickets = Array.from({ length: 200 }, (_, i) => ticket(i))
    h.db.tables.ticket_notes = Array.from({ length: 200 }, (_, i) => ({
      id: `n-${i}`, account_id: 'acct-1', ticket_id: `t-${i}`, body: `note ${i}`,
      author_id: null, author_name: 'A', source: 'crm', created_at: '2026-12-14T09:00:00Z',
    }))
    const calls: string[] = []
    const realFrom = h.db.from
    h.db.from = (t: string) => { calls.push(t); return realFrom(t) }
    const body = await (await listTickets(req('/api/v1/tickets?limit=200'))).json()
    expect(body.data.every((t: { notes: unknown[] }) => t.notes.length === 1)).toBe(true)
    expect(calls.filter((t) => t === 'ticket_notes')).toHaveLength(2) // 100 + 100
  })

  it('401 without a key, 403 without tickets:read', async () => {
    expect((await listTickets(req('/api/v1/tickets', { headers: {} }))).status).toBe(401)
    h.scopes = ['messages:send']
    const res = await listTickets(req('/api/v1/tickets'))
    expect(res.status).toBe(403)
    expect((await res.json()).error.message).toMatch(/tickets:read/)
  })
})

describe('GET / PATCH /api/v1/tickets/{id}', () => {
  it('reads one ticket; another account\'s id is 404', async () => {
    expect((await getTicket(req('/api/v1/tickets/t-1'), params({ id: 't-1' }))).status).toBe(200)
    expect((await getTicket(req('/api/v1/tickets/t-3'), params({ id: 't-3' }))).status).toBe(404)
    expect((await getTicket(req('/api/v1/tickets/nope'), params({ id: 'nope' }))).status).toBe(404)
  })

  it('PATCH resolves, returns the ticket, and fires ticket.updated', async () => {
    const res = await patchTicket(req('/api/v1/tickets/t-1', { method: 'PATCH', body: { status: 'resolved' } }), params({ id: 't-1' }))
    expect(res.status).toBe(200)
    expect((await res.json()).data.status).toBe('resolved')
    expect(h.dispatch).toHaveBeenCalledWith(h.db, 'acct-1', 'ticket.updated', expect.objectContaining({ id: 't-1' }))
  })

  it('PATCH with the same values is a no-op (no webhook → no LMS echo loop)', async () => {
    const res = await patchTicket(req('/api/v1/tickets/t-1', { method: 'PATCH', body: { status: 'open', priority: 'high' } }), params({ id: 't-1' }))
    expect(res.status).toBe(200)
    expect(h.dispatch).not.toHaveBeenCalled()
  })

  it('PATCH validation: bad JSON, bad values, empty body → 400', async () => {
    for (const body of ['{not json', { status: 'pending' }, { priority: 'urgent' }, {}]) {
      const res = await patchTicket(req('/api/v1/tickets/t-1', { method: 'PATCH', body }), params({ id: 't-1' }))
      expect(res.status).toBe(400)
    }
  })

  it('PATCH needs tickets:write; read-only key gets 403', async () => {
    h.scopes = ['tickets:read']
    const res = await patchTicket(req('/api/v1/tickets/t-1', { method: 'PATCH', body: { status: 'resolved' } }), params({ id: 't-1' }))
    expect(res.status).toBe(403)
    expect(h.db.tables.tickets[0].status).toBe('open')
  })

  it('PATCH on another account\'s ticket → 404, untouched', async () => {
    const res = await patchTicket(req('/api/v1/tickets/t-3', { method: 'PATCH', body: { status: 'resolved' } }), params({ id: 't-3' }))
    expect(res.status).toBe(404)
    expect(h.db.tables.tickets[2].status).toBe('open')
  })

  it('PATCH re-open that clashes with another open ticket → 409', async () => {
    h.db.onInsert = undefined
    const realFrom = h.db.from
    h.db.from = (t: string) => {
      const b = realFrom(t) as unknown as { update: (p: unknown) => unknown }
      if (t === 'tickets') {
        const origUpdate = b.update.bind(b)
        b.update = (p: unknown) => {
          const chain = origUpdate(p) as { eq: (...a: unknown[]) => unknown }
          return { eq: () => ({ eq: async () => ({ error: { code: '23505', message: 'duplicate' } }) }), _chain: chain }
        }
      }
      return b as never
    }
    const res = await patchTicket(req('/api/v1/tickets/t-2', { method: 'PATCH', body: { status: 'open' } }), params({ id: 't-2' }))
    expect(res.status).toBe(409)
    expect((await res.json()).error.code).toBe('conflict')
  })
})

describe('notes via the API (LMS)', () => {
  it('POST adds an LMS note and returns the ticket with it (201)', async () => {
    const res = await postNote(req('/api/v1/tickets/t-1/notes', { method: 'POST', body: { body: 'Payment link sent', author_name: 'Admin Ravi' } }), params({ id: 't-1' }))
    expect(res.status).toBe(201)
    const t = (await res.json()).data
    expect(t.notes).toHaveLength(1)
    expect(t.notes[0]).toMatchObject({ body: 'Payment link sent', author_name: 'Admin Ravi', source: 'lms' })
    expect(h.dispatch).toHaveBeenCalledTimes(1)
  })

  it('POST validation: empty / too long / not JSON → 400; foreign ticket → 404', async () => {
    for (const body of [{ body: '' }, { body: 'x'.repeat(2001) }, '{nope']) {
      expect((await postNote(req('/api/v1/tickets/t-1/notes', { method: 'POST', body }), params({ id: 't-1' }))).status).toBe(400)
    }
    expect((await postNote(req('/api/v1/tickets/t-3/notes', { method: 'POST', body: { body: 'x' } }), params({ id: 't-3' }))).status).toBe(404)
  })

  it('POST needs tickets:write', async () => {
    h.scopes = ['tickets:read']
    expect((await postNote(req('/api/v1/tickets/t-1/notes', { method: 'POST', body: { body: 'x' } }), params({ id: 't-1' }))).status).toBe(403)
  })

  it('DELETE removes an LMS note but refuses a CRM note (403)', async () => {
    h.db.tables.ticket_notes = [
      { id: 'n-lms', account_id: 'acct-1', ticket_id: 't-1', body: 'a', author_id: null, author_name: 'R', source: 'lms', created_at: '2026-12-14T09:00:00Z' },
      { id: 'n-crm', account_id: 'acct-1', ticket_id: 't-1', body: 'b', author_id: 'u-9', author_name: 'K', source: 'crm', created_at: '2026-12-14T09:01:00Z' },
    ]
    const ok = await deleteNote(req('/api/v1/tickets/t-1/notes/n-lms', { method: 'DELETE' }), params({ id: 't-1', noteId: 'n-lms' }))
    expect(ok.status).toBe(200)
    expect((await ok.json()).data.notes.map((n: { id: string }) => n.id)).toEqual(['n-crm'])
    const no = await deleteNote(req('/api/v1/tickets/t-1/notes/n-crm', { method: 'DELETE' }), params({ id: 't-1', noteId: 'n-crm' }))
    expect(no.status).toBe(403)
    expect((await no.json()).error.message).toMatch(/only be deleted in the CRM/)
  })

  it('DELETE unknown note → 404', async () => {
    expect((await deleteNote(req('/api/v1/tickets/t-1/notes/zzz', { method: 'DELETE' }), params({ id: 't-1', noteId: 'zzz' }))).status).toBe(404)
  })
})

describe('CRM dashboard routes', () => {
  it('agent can change status; webhook fires', async () => {
    const res = await dashPatch(req('/api/tickets/t-1', { method: 'PATCH', body: { status: 'in_progress' } }), params({ id: 't-1' }))
    expect(res.status).toBe(200)
    expect(h.db.tables.tickets[0].status).toBe('in_progress')
    expect(h.dispatch).toHaveBeenCalledTimes(1)
  })

  it('CRM page sends priority "normal" — still accepted', async () => {
    const res = await dashPatch(req('/api/tickets/t-1', { method: 'PATCH', body: { priority: 'normal' } }), params({ id: 't-1' }))
    expect(res.status).toBe(200)
    expect(h.db.tables.tickets[0].priority).toBe('normal')
  })

  it('resolving stamps who resolved it', async () => {
    await dashPatch(req('/api/tickets/t-1', { method: 'PATCH', body: { status: 'resolved' } }), params({ id: 't-1' }))
    expect(h.db.tables.tickets[0].resolved_by).toBe('u-1')
  })

  it('viewer cannot change tickets or add notes (403)', async () => {
    h.role = 'viewer'
    expect((await dashPatch(req('/api/tickets/t-1', { method: 'PATCH', body: { status: 'resolved' } }), params({ id: 't-1' }))).status).toBe(403)
    expect((await dashPostNote(req('/api/tickets/t-1/notes', { method: 'POST', body: { body: 'x' } }), params({ id: 't-1' }))).status).toBe(403)
    expect(h.db.tables.tickets[0].status).toBe('open')
  })

  it('agent adds a note signed with their profile name', async () => {
    h.db.tables.profiles = [{ user_id: 'u-1', full_name: 'Kavya' }]
    const res = await dashPostNote(req('/api/tickets/t-1/notes', { method: 'POST', body: { body: 'Called her' } }), params({ id: 't-1' }))
    expect(res.status).toBe(201)
    expect(h.db.tables.ticket_notes[0]).toMatchObject({ author_id: 'u-1', author_name: 'Kavya', source: 'crm' })
  })

  it('agent can delete their own note, not someone else\'s; admin can delete any', async () => {
    h.db.tables.ticket_notes = [
      { id: 'mine', account_id: 'acct-1', ticket_id: 't-1', body: 'a', author_id: 'u-1', author_name: 'Me', source: 'crm', created_at: '2026-12-14T09:00:00Z' },
      { id: 'theirs', account_id: 'acct-1', ticket_id: 't-1', body: 'b', author_id: 'u-2', author_name: 'X', source: 'crm', created_at: '2026-12-14T09:01:00Z' },
      { id: 'lms', account_id: 'acct-1', ticket_id: 't-1', body: 'c', author_id: null, author_name: 'R', source: 'lms', created_at: '2026-12-14T09:02:00Z' },
    ]
    const del = (id: string) => dashDeleteNote(req(`/api/tickets/t-1/notes/${id}`, { method: 'DELETE' }), params({ id: 't-1', noteId: id }))
    expect((await del('theirs')).status).toBe(403)
    expect((await del('mine')).status).toBe(200)
    h.role = 'admin'
    expect((await del('theirs')).status).toBe(200)
    expect((await del('lms')).status).toBe(200)
    expect(h.db.tables.ticket_notes).toHaveLength(0)
  })
})
