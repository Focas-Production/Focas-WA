// ============================================================
// DELETE /api/v1/tickets/{id}/notes/{noteId} (scope: tickets:write)
// Only notes written through the API (source 'lms') can be deleted
// here; notes written in the CRM are deleted in the CRM.
// Returns the full ticket (with notes). Fires `ticket.updated`.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context'
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond'
import { deleteTicketNote, readPublicTicket } from '@/lib/tickets/server'

const HTTP: Record<string, number> = { bad_request: 400, not_found: 404, forbidden: 403, internal: 500 }

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string; noteId: string }> },
) {
  try {
    const ctx = await requireApiKey(request, 'tickets:write')
    const { id, noteId } = await params
    const result = await deleteTicketNote(ctx.supabase, {
      accountId: ctx.accountId,
      ticketId: id,
      noteId,
      canDelete: (note) => note.source === 'lms',
    })
    if (!result.ok) {
      const message =
        result.code === 'forbidden' ? 'Notes written in the CRM can only be deleted in the CRM' : result.message
      return fail(result.code, message, HTTP[result.code] ?? 500)
    }
    const ticket = await readPublicTicket(ctx.supabase, ctx.accountId, id)
    return ticket ? ok(ticket) : fail('not_found', 'Ticket not found', 404)
  } catch (err) {
    return toApiErrorResponse(err)
  }
}
