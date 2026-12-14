// ============================================================
// GET /api/v1/tickets — list AI support tickets (scope: tickets:read)
//
// Query:
//   status          open | in_progress | resolved | active (= not resolved)
//   priority        high | medium | low
//   updated_since   ISO time — only tickets changed at/after it, oldest
//                   change first. Use for incremental sync: pass back
//                   `meta.next_updated_since` until `meta.has_more` is false.
//   limit           1–200 (default 100)
//
// Without `updated_since`, newest activity first.
// ============================================================

import { NextResponse } from 'next/server'
import { requireApiKey } from '@/lib/auth/api-context'
import { fail, toApiErrorResponse } from '@/lib/api/v1/respond'
import {
  TICKET_SELECT,
  loadNotes,
  parsePriority,
  parseStatus,
  serializeTicket,
  type TicketRow,
} from '@/lib/tickets/server'

const DEFAULT_LIMIT = 100
const MAX_LIMIT = 200

export async function GET(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'tickets:read')
    const url = new URL(request.url)

    const rawLimit = Number(url.searchParams.get('limit'))
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1
        ? Math.min(MAX_LIMIT, Math.floor(rawLimit))
        : DEFAULT_LIMIT

    let q = ctx.supabase
      .from('tickets')
      .select(TICKET_SELECT)
      .eq('account_id', ctx.accountId)

    const statusParam = url.searchParams.get('status')
    if (statusParam) {
      if (statusParam === 'active') {
        q = q.neq('status', 'resolved')
      } else {
        const status = parseStatus(statusParam)
        if (!status) return fail('bad_request', 'Invalid status', 400)
        q = q.eq('status', status)
      }
    }

    const priorityParam = url.searchParams.get('priority')
    if (priorityParam) {
      const priority = parsePriority(priorityParam)
      if (!priority) return fail('bad_request', 'Invalid priority', 400)
      q = q.eq('priority', priority)
    }

    const since = url.searchParams.get('updated_since')
    if (since) {
      if (Number.isNaN(Date.parse(since))) {
        return fail('bad_request', 'updated_since must be an ISO date-time', 400)
      }
      q = q
        .gte('updated_at', new Date(since).toISOString())
        .order('updated_at', { ascending: true })
        .order('id', { ascending: true })
    } else {
      q = q.order('last_message_at', { ascending: false })
    }

    const { data, error } = await q.limit(limit + 1)
    if (error) {
      console.error('[api/v1/tickets] list error:', error)
      return fail('internal', 'Failed to list tickets', 500)
    }

    const rows = (data ?? []) as unknown as TicketRow[]
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    const notes = await loadNotes(ctx.supabase, ctx.accountId, page.map((r) => r.id))
    return NextResponse.json({
      data: page.map((r) => serializeTicket(r, notes.get(r.id) ?? [])),
      meta: {
        has_more: hasMore,
        // Inclusive cursor: the next page may repeat boundary rows, so
        // receivers should upsert by `id` (idempotent).
        next_updated_since: since && page.length ? page[page.length - 1].updated_at : null,
      },
    })
  } catch (err) {
    return toApiErrorResponse(err)
  }
}
