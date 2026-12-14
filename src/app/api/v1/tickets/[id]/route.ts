// ============================================================
// GET   /api/v1/tickets/{id} — read one ticket   (scope: tickets:read)
// PATCH /api/v1/tickets/{id} — change it          (scope: tickets:write)
//   body: { "status"?: "open"|"in_progress"|"resolved",
//           "priority"?: "high"|"medium"|"low" }
// A PATCH that changes something fires the `ticket.updated` webhook.
// Account-scoped: a foreign id → 404.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context'
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond'
import { readPublicTicket, updateTicket } from '@/lib/tickets/server'

const HTTP: Record<string, number> = {
  bad_request: 400,
  not_found: 404,
  conflict: 409,
  internal: 500,
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireApiKey(request, 'tickets:read')
    const { id } = await params
    const ticket = await readPublicTicket(ctx.supabase, ctx.accountId, id)
    if (!ticket) return fail('not_found', 'Ticket not found', 404)
    return ok(ticket)
  } catch (err) {
    return toApiErrorResponse(err)
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireApiKey(request, 'tickets:write')
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return fail('bad_request', 'Body must be a JSON object', 400)
    }
    const result = await updateTicket(ctx.supabase, {
      accountId: ctx.accountId,
      ticketId: id,
      status: body.status,
      priority: body.priority,
      userId: null,
    })
    if (!result.ok) return fail(result.code, result.message, HTTP[result.code] ?? 500)
    const ticket = await readPublicTicket(ctx.supabase, ctx.accountId, id)
    return ticket ? ok(ticket) : fail('not_found', 'Ticket not found', 404)
  } catch (err) {
    return toApiErrorResponse(err)
  }
}
