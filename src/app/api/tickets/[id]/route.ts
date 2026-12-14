import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { updateTicket } from '@/lib/tickets/server'

const STATUS_FOR: Record<string, number> = {
  bad_request: 400,
  not_found: 404,
  conflict: 409,
  internal: 500,
}

/**
 * PATCH /api/tickets/{id}  (agent+)
 * Body: { status?: 'open'|'in_progress'|'resolved', priority?: 'high'|'medium'|'low' }
 *
 * Goes through the server (not a direct browser write) so every change
 * fires the `ticket.updated` webhook that keeps the LMS in sync.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }

    const result = await updateTicket(supabase, {
      accountId,
      ticketId: id,
      status: body.status,
      priority: body.priority,
      userId,
      // Webhook endpoints (and their secrets) are read via service role.
      webhookDb: supabaseAdmin(),
    })
    if (!result.ok) {
      return NextResponse.json(
        { error: result.message, code: result.code },
        { status: STATUS_FOR[result.code] ?? 500 },
      )
    }
    return NextResponse.json({ ticket: result.ticket })
  } catch (err) {
    return toErrorResponse(err)
  }
}
