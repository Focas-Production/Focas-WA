import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { addTicketNote } from '@/lib/tickets/server'

const HTTP: Record<string, number> = { bad_request: 400, not_found: 404, forbidden: 403, internal: 500 }

/**
 * POST /api/tickets/{id}/notes  (agent+)   body: { body: string }
 * Internal staff note — never sent to the student. Syncs to the LMS
 * via the ticket.updated webhook.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const { id } = await params
    const payload = await request.json().catch(() => null)

    const { data: profile } = await supabase
      .from('profiles')
      .select('full_name')
      .eq('user_id', userId)
      .maybeSingle()

    const result = await addTicketNote(supabaseAdmin(), {
      accountId,
      ticketId: id,
      body: payload?.body,
      authorId: userId,
      authorName: profile?.full_name || null,
      source: 'crm',
    })
    if (!result.ok) {
      return NextResponse.json({ error: result.message }, { status: HTTP[result.code] ?? 500 })
    }
    return NextResponse.json({ note: result.note }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
