// ============================================================
// POST /api/v1/tickets/{id}/notes — add an internal note (scope: tickets:write)
//   body: { "body": "text (max 2000)", "author_name"?: "who wrote it" }
// Returns the full ticket (with notes). Fires `ticket.updated`.
// Notes are staff-only; they are never sent to the student.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context'
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond'
import { addTicketNote, readPublicTicket } from '@/lib/tickets/server'

const HTTP: Record<string, number> = { bad_request: 400, not_found: 404, forbidden: 403, internal: 500 }

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireApiKey(request, 'tickets:write')
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return fail('bad_request', 'Body must be a JSON object', 400)

    const result = await addTicketNote(ctx.supabase, {
      accountId: ctx.accountId,
      ticketId: id,
      body: body.body,
      authorName: body.author_name,
      source: 'lms',
    })
    if (!result.ok) return fail(result.code, result.message, HTTP[result.code] ?? 500)
    const ticket = await readPublicTicket(ctx.supabase, ctx.accountId, id)
    return ticket ? ok(ticket, 201) : fail('not_found', 'Ticket not found', 404)
  } catch (err) {
    return toApiErrorResponse(err)
  }
}
