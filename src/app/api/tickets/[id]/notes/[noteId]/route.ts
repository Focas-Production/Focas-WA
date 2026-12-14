import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { deleteTicketNote } from '@/lib/tickets/server'

const HTTP: Record<string, number> = { bad_request: 400, not_found: 404, forbidden: 403, internal: 500 }

/** DELETE /api/tickets/{id}/notes/{noteId} — the note's author, or an admin. */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; noteId: string }> },
) {
  try {
    const { accountId, userId, role } = await requireRole('agent')
    const { id, noteId } = await params
    const result = await deleteTicketNote(supabaseAdmin(), {
      accountId,
      ticketId: id,
      noteId,
      canDelete: (note) => note.author_id === userId || hasMinRole(role, 'admin'),
    })
    if (!result.ok) {
      return NextResponse.json({ error: result.message }, { status: HTTP[result.code] ?? 500 })
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
